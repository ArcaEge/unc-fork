//! Edges whose curve isn't known, though it is known where they end: the file
//! has it in a form that cadmpeg can't read, or has it just as where two faces
//! meet, which takes long to make an exact curve of. A face can't be drawn
//! without its edges, so each gets a line along where it runs: the path that one
//! of its faces has for it, or else where its two faces meet.

use std::cell::OnceCell;
use std::collections::HashMap;

use cadmpeg_ir::eval::admission::EvaluationAdmission;
use cadmpeg_ir::eval::{analytic_surface_parameters, model_surface_partials_by_id, model_surface_point_by_id, nurbs_surface_parameter_and_partials_near_point_cached, pcurve_point_and_tangent, NurbsSurfaceNearPointCache};
use cadmpeg_ir::geometry::nurbs::NurbsSurface;
use cadmpeg_ir::geometry::pcurve::Pcurve;
use cadmpeg_ir::geometry::sampled::{PolylineCurve, PolylineSamples, PolylineVertex};
use cadmpeg_ir::geometry::{CurveGeometry, SolvedCurveGeometry, SolvedSurfaceGeometry, SurfaceGeometry};
use cadmpeg_ir::ids::EdgeId;
use cadmpeg_ir::index::ModelIndex;
use cadmpeg_ir::math::{Point2, Point3, Vector3};
use cadmpeg_ir::scalar::ParameterInterval;
use cadmpeg_ir::topology::{Coedge, Edge};
use cadmpeg_ir::CadIr;

/// How far a line may be from its place, as a part of how far the mesh may be
/// from the shape, and its ends from the faces, in millimetres.
const NEAR: f64 = 0.05;
const ENDS: f64 = 0.01;
/// Each line is halved at least and at most this often (fewer times where some
/// points of it are known), and further where it turns more than this in one
/// piece.
const LEAST: u32 = 2;
const MOST: u32 = 9;
const TURN: f64 = std::f64::consts::PI / 24.0;
/// The same where it is less than that part of the fineness off, as the mesh does.
const SEEN: f64 = 0.08;
const COARSE: f64 = 0.35;
/// The sine of the least angle at which two faces are said to cross: about a
/// degree.
const SMOOTH: f64 = 0.02;

/// Gives those edges their lines, for a mesh of that fineness. One that nothing
/// says the way of is left, as is one that isn't in `shown`, where that is given:
/// the points that the file's own mesh has along each, between its ends.
pub fn mend(ir: &mut CadIr, fineness: f64, shown: Option<&HashMap<EdgeId, Vec<Point3>>>) {
    let geometry = &ir.geometry;
    let unread: HashMap<&str, usize> = geometry
        .curves
        .iter()
        .enumerate()
        .filter(|(_, curve)| matches!(curve.geometry.solved(), None | Some(SolvedCurveGeometry::Unknown { .. })))
        .map(|(k, curve)| (curve.id.as_str(), k))
        .collect();
    if unread.is_empty() {
        return;
    }
    let mut edges: HashMap<&str, usize> = HashMap::new();
    let mut found: Vec<(&Edge, usize, Vec<&Coedge>)> = Vec::new();
    let mut shared: HashMap<usize, usize> = HashMap::new();
    for edge in &geometry.edges {
        if let Some(&k) = edge.curve().and_then(|curve| unread.get(curve.as_str())) {
            edges.insert(edge.id.as_str(), found.len());
            found.push((edge, k, Vec::new()));
            *shared.entry(k).or_default() += 1;
        }
    }
    for coedge in &geometry.coedges {
        if let Some(&k) = edges.get(coedge.edge.as_str()) {
            found[k].2.push(coedge);
        }
    }
    let index = ModelIndex::new_model_only(ir);
    let loops: HashMap<&str, &str> = geometry.loops.iter().map(|one| (one.id.as_str(), one.face.as_str())).collect();
    let faces: HashMap<&str, &str> = geometry.faces.iter().map(|one| (one.id.as_str(), one.surface.as_str())).collect();
    let numbers: HashMap<&str, usize> = geometry.surfaces.iter().enumerate().map(|(k, one)| (one.id.as_str(), k)).collect();
    let paths: HashMap<&str, &Pcurve> = geometry.pcurves.iter().map(|one| (one.id.as_str(), one)).collect();
    let points: HashMap<&str, Point3> = geometry.points.iter().map(|one| (one.id.as_str(), one.position().get())).collect();
    let vertices: HashMap<&str, Point3> = geometry.vertices.iter().filter_map(|one| Some((one.id.as_str(), *points.get(one.point.as_str())?))).collect();
    let mut places: HashMap<usize, Place> = HashMap::new();
    let near = fineness * NEAR;

    let mut lines: Vec<(usize, EdgeId, ParameterInterval, PolylineCurve)> = Vec::new();
    for (edge, k, uses) in &found {
        // (A curve that several edges run along is no one's own.)
        if shared[k] > 1 {
            continue;
        }
        let Some(ends) = &edge.ends else { continue };
        let (Some(&start), Some(&end)) = (vertices.get(ends.start.as_str()), vertices.get(ends.end.as_str())) else { continue };
        if start == end {
            continue;
        }
        let sides: Vec<(&Coedge, usize)> = uses.iter().filter_map(|coedge| Some((*coedge, *numbers.get(faces.get(loops.get(coedge.owner_loop.as_str())?)?)?))).collect();
        for (_, side) in &sides {
            places.entry(*side).or_insert_with(|| Place::new(&index, *side));
        }
        let between = match shown {
            Some(shown) => {
                let Some(points) = shown.get(&edge.id) else { continue };
                points.as_slice()
            }
            None => &[],
        };
        let least = if shown.is_none() { LEAST } else { u32::from(between.is_empty()) };
        let run = Run { near, fineness, least, last: shown.is_none(), ends: [start, end], between };
        let line = sides.iter().find_map(|(coedge, side)| run.path(coedge, &paths, &places[side])).or_else(|| {
            let [(_, one), (_, other)] = sides.as_slice() else { return None };
            let mut pair = [places.remove(one)?, places.remove(other)?];
            let line = run.meeting(&mut pair);
            let [first, second] = pair;
            places.insert(*one, first);
            places.insert(*other, second);
            line
        });
        let Some(line) = line else { continue };
        let Ok(range) = ParameterInterval::new([0.0, (line.len() - 1) as f64]) else { continue };
        let parted: Vec<_> = line.into_iter().enumerate().map(|(k, point)| PolylineVertex { parameter: k as f64, point }).collect();
        let Ok(vertices) = parted.try_into() else { continue };
        if let Ok(line) = PolylineCurve::new(PolylineSamples::Parameterized { vertices }, near) {
            lines.push((*k, edge.id.clone(), range, line));
        }
    }
    let mut ranges: HashMap<EdgeId, ParameterInterval> = HashMap::new();
    for (k, edge, range, line) in lines {
        let line = SolvedCurveGeometry::Polyline(line);
        match &mut ir.geometry.curves[k].geometry {
            CurveGeometry::Procedural { cache, .. } => *cache = Some(line),
            geometry => *geometry = CurveGeometry::Solved(line),
        }
        ranges.insert(edge, range);
    }
    for edge in ir.geometry.edges.iter_mut() {
        if let Some(range) = ranges.remove(&edge.id) {
            edge.set_param_range(Some(range));
        }
    }
}

/// An edge that gets a line.
struct Run<'a> {
    near: f64,
    fineness: f64,
    least: u32,
    /// Nothing else gives the edge a curve: one that may be a little off is
    /// better than none.
    last: bool,
    ends: [Point3; 2],
    /// Some points that it goes through, in order.
    between: &'a [Point3],
}

impl Run<'_> {
    /// The path that a face has for the edge.
    fn path(&self, coedge: &Coedge, paths: &HashMap<&str, &Pcurve>, place: &Place) -> Option<Vec<Point3>> {
        let [on] = coedge.pcurves.as_slice() else { return None };
        let own = *paths.get(on.pcurve.as_str())?;
        let range = on.parameter_range.map(|range| range.endpoints()).or_else(|| own.stated_range_of(on))?;
        let point = |t: f64| {
            let at = pcurve_point_and_tangent(EvaluationAdmission::Standard, &own.geometry, t).point.ok()?.get();
            place.point(at)
        };
        let [from, to] = if point(range[0])?.distance(self.ends[0]) <= point(range[1])?.distance(self.ends[0]) { range } else { [range[1], range[0]] };
        self.along(from, to, point)
    }

    /// The line of what `point` gives from one number to another, if that starts
    /// and ends where the edge does.
    fn along(&self, from: f64, to: f64, point: impl Fn(f64) -> Option<Point3>) -> Option<Vec<Point3>> {
        let off = ENDS.max(self.ends[0].distance(self.ends[1]) * 1e-3);
        if point(from)?.distance(self.ends[0]) > off || point(to)?.distance(self.ends[1]) > off {
            return None;
        }
        let line = self.halved(self.ends, (from, to), &|_, _, _, _| false, &mut |from, to, _, _| {
            let middle = f64::midpoint(*from, *to);
            Some((middle, point(middle)?))
        })?;
        // (Round a closed surface there are two ways, and an arc of half a turn
        // is about this much longer than the points say.)
        let long = |points: &mut dyn Iterator<Item = Point3>| {
            let mut last = self.ends[0];
            points.map(|point| std::mem::replace(&mut last, point).distance(point)).sum::<f64>()
        };
        let known = long(&mut self.between.iter().copied().chain([self.ends[1]]));
        let right = long(&mut line.iter().copied()) <= known * 1.6 && self.between.iter().all(|point| away(*point, &line) <= self.fineness);
        right.then_some(line)
    }

    /// Where two faces meet, from one end to the other.
    fn meeting(&self, places: &mut [Place; 2]) -> Option<Vec<Point3>> {
        let [start, end] = self.ends;
        let mut at = [[Point2 { u: 0.0, v: 0.0 }; 2]; 2];
        for (place, at) in places.iter_mut().zip(&mut at) {
            for (at, point) in at.iter_mut().zip(self.ends) {
                *at = place.end(point)?;
            }
        }
        // Most run along a side of a spline, as a blend's do.
        for (k, [from, to]) in at.into_iter().enumerate() {
            let Some([[u0, u1], [v0, v1]]) = places[k].spans() else { continue };
            let ((du, dv), other) = (((to.u - from.u).abs() / (u1 - u0), (to.v - from.v).abs() / (v1 - v0)), 1 - k);
            if du.min(dv) > 1e-6 {
                continue;
            }
            let on = |t: f64| Point2 { u: from.u + (to.u - from.u) * t, v: from.v + (to.v - from.v) * t };
            let (own, beside) = if k == 0 { let [a, b] = places; (a, b) } else { let [a, b] = places; (b, a) };
            let mut both = true;
            for t in [0.5, 0.27] {
                let point = own.point(on(t))?;
                let seed = blend(at[other][0], at[other][1], t);
                both = both && beside.near(point, Some(seed)).is_some_and(|(_, foot, _)| foot.distance(point) <= self.near.max(ENDS));
            }
            if both {
                if let Some(line) = self.along(0.0, 1.0, |t| own.point(on(t))) {
                    return Some(line);
                }
            }
        }
        let mut line = vec![start];
        let there = |places: &[Place; 2], at: [Point2; 2]| Meets { at, way: places[0].out(at[0]).zip(places[1].out(at[1])).and_then(|(n, m)| way(n, m)) };
        let mut from = there(places, [at[0][0], at[1][0]]);
        for (k, point) in self.between.iter().copied().chain([end]).enumerate() {
            let to = if k == self.between.len() { [at[0][1], at[1][1]] } else {
                let mut on = |k: usize| places[k].near(point, Some(from.at[k])).filter(|(_, foot, _)| foot.distance(point) <= ENDS).map(|(at, ..)| at).or_else(|| places[k].found(point));
                [on(0)?, on(1)?]
            };
            let to = there(places, to);
            let last = line[line.len() - 1];
            line.extend(self.piece(places, [last, point], [from, to])?.into_iter().skip(1));
            from = to;
        }
        Some(line)
    }

    /// The same between two points not far apart, and where they are on each.
    fn piece(&self, places: &mut [Place; 2], ends: [Point3; 2], [from, to]: [Meets; 2]) -> Option<Vec<Point3>> {
        let reach = ends[0].distance(ends[1]);
        self.halved(ends, (from, to), &|from, to, a, b| self.straight(from, to, a, b), &mut |from, to, a, b| {
            let mut seeds = [blend(from.at[0], to.at[0], 0.5), blend(from.at[1], to.at[1], 0.5)];
            let middle = Point3::new(f64::midpoint(a.x, b.x), f64::midpoint(a.y, b.y), f64::midpoint(a.z, b.z));
            let mut point = middle;
            let mut off_by = f64::INFINITY;
            for _ in 0..24 {
                let mut feet = [(Point3::new(0.0, 0.0, 0.0), Vector3::new(0.0, 0.0, 0.0)); 2];
                for k in 0..2 {
                    let (seed, foot, normal) = places[k].near(point, Some(seeds[k]))?;
                    (seeds[k], feet[k]) = (seed, (foot, normal));
                }
                let [(one, n), (other, m)] = feet;
                let far = one.distance(point).max(other.distance(point));
                // (Some faces don't quite meet: that is as near as it gets.)
                let cross = n.cross(m).norm();
                // (The less they cross, the more a little off is along them.)
                let share = if self.last { 1.0 } else { cross };
                let smooth = cross < SMOOTH;
                if smooth && (!self.last || far > ENDS) {
                    return None;
                }
                if smooth || far <= self.near * share || (far <= ENDS * share && far > off_by * 0.7) {
                    // (No further off than the ends are apart, or it is another place.)
                    return (point.distance(middle) <= reach).then_some((Meets { at: seeds, way: way(n, m) }, point));
                }
                off_by = far;
                // Where the planes that touch both there meet. (Where one face runs
                // on into the other, that would say nothing of where along them.)
                let (off, away) = (one.vector_from(point), other.vector_from(point));
                let (r, s, c) = (off.dot(n), away.dot(m), n.dot(m));
                let apart = cross * cross;
                let (p, q) = ((r - c * s) / apart, (s - c * r) / apart);
                let by = Vector3::new(n.x * p + m.x * q, n.y * p + m.y * q, n.z * p + m.z * q);
                point = Point3::new(point.x + by.x, point.y + by.y, point.z + by.z);
            }
            None
        })
    }

    /// Whether where two faces meet runs so straight from one place to another
    /// that there is no need to look half way: the way it goes at each says how
    /// far it can bend between them. (That look takes longest of all, and most
    /// find nothing.)
    fn straight(&self, from: &Meets, to: &Meets, a: Point3, b: Point3) -> bool {
        let (Some(one), Some(other)) = (from.way, to.way) else { return false };
        let along = b.vector_from(a);
        let far = along.norm();
        let off = |way: Vector3| way.cross(along).norm() / far;
        // (Ends that lean away by as much as this are an arc of four times that
        // over its length high.)
        let lean = off(one).max(off(other));
        one.dot(along) * other.dot(along) > 0.0 && lean * far / 4.0 <= self.fineness * SEEN && lean * 2.0 <= COARSE
    }

    /// A line from end to end, halved by what `middle` gives between two places
    /// for as long as it bends, which it doesn't where `straight` says so.
    fn halved<T>(&self, ends: [Point3; 2], (from, to): (T, T), straight: &impl Fn(&T, &T, Point3, Point3) -> bool, middle: &mut impl FnMut(&T, &T, Point3, Point3) -> Option<(T, Point3)>) -> Option<Vec<Point3>> {
        #[allow(clippy::too_many_arguments)]
        fn halve<T>(run: &Run, (from, a): (&T, Point3), (to, b): (&T, Point3), depth: u32, straight: &impl Fn(&T, &T, Point3, Point3) -> bool, middle: &mut impl FnMut(&T, &T, Point3, Point3) -> Option<(T, Point3)>, out: &mut Vec<Point3>) -> Option<()> {
            let far = a.distance(b);
            if far > run.near && depth < MOST && !(depth >= run.least && straight(from, to, a, b)) {
                let (at, point) = middle(from, to, a, b)?;
                let bend = point.distance(Point3::new(f64::midpoint(a.x, b.x), f64::midpoint(a.y, b.y), f64::midpoint(a.z, b.z)));
                // (An arc turns by about eight times its height over its length.)
                let turn = bend * 8.0 / far;
                let bends = bend > run.fineness || turn > if bend > run.fineness * SEEN { TURN } else { COARSE };
                if depth < run.least || bends {
                    let before = out.len();
                    halve(run, (from, a), (&at, point), depth + 1, straight, middle, out)?;
                    let place = out.len();
                    out.push(point);
                    halve(run, (&at, point), (to, b), depth + 1, straight, middle, out)?;
                    // (One that was only looked at, and found straight.)
                    if !bends && out.len() == before + 1 {
                        out.remove(place);
                    }
                }
            }
            Some(())
        }
        let mut out = vec![ends[0]];
        halve(self, (&from, ends[0]), (&to, ends[1]), 0, straight, middle, &mut out)?;
        out.push(ends[1]);
        Some(out)
    }
}

/// A place where two faces meet: where it is on each, and which way they do
/// there, if they don't just touch.
#[derive(Clone, Copy)]
struct Meets {
    at: [Point2; 2],
    way: Option<Vector3>,
}

/// The way that two faces meet, by what is out of each.
fn way(n: Vector3, m: Vector3) -> Option<Vector3> {
    let way = n.cross(m);
    let sine = way.norm();
    (sine >= SMOOTH).then(|| Vector3::new(way.x / sine, way.y / sine, way.z / sine))
}

/// How far a point is from a line.
fn away(point: Point3, line: &[Point3]) -> f64 {
    let each = line.windows(2).map(|two| {
        let (along, out) = (two[1].vector_from(two[0]), point.vector_from(two[0]));
        let t = (out.dot(along) / along.dot(along)).clamp(0.0, 1.0);
        let t = if t.is_finite() { t } else { 0.0 };
        point.distance(Point3::new(two[0].x + along.x * t, two[0].y + along.y * t, two[0].z + along.z * t))
    });
    each.fold(f64::INFINITY, f64::min)
}

fn blend(a: Point2, b: Point2, t: f64) -> Point2 {
    Point2 { u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t }
}

/// A spline, what was last looked for on it, its corners and its knots.
type Spline<'a> = (&'a NurbsSurface, NurbsSurfaceNearPointCache<'a>, Vec<(Point2, Point3)>, OnceCell<Vec<(Point2, Point3)>>);

/// A surface, and what is kept of it from one look to the next.
struct Place<'a> {
    index: &'a ModelIndex<'a>,
    number: usize,
    spline: Option<Spline<'a>>,
    /// Where on it the ends of edges were found: each is the end of another too.
    ends: HashMap<[u64; 3], Option<Point2>>,
}

impl<'a> Place<'a> {
    fn new(index: &'a ModelIndex<'a>, number: usize) -> Self {
        let mut place = Self { index, number, spline: None, ends: HashMap::new() };
        if let Some(SolvedSurfaceGeometry::Nurbs(spline)) = place.geometry().solved() {
            place.spline = Some((spline, NurbsSurfaceNearPointCache::new(spline), Vec::new(), OnceCell::new()));
            if let Some([[u0, u1], [v0, v1]]) = place.spans() {
                let corners = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)].into_iter().filter_map(|(u, v)| Some((Point2 { u, v }, place.point(Point2 { u, v })?))).collect();
                if let Some(spline) = &mut place.spline {
                    spline.2 = corners;
                }
            }
        }
        place
    }

    fn geometry(&self) -> &'a SurfaceGeometry {
        &self.index.ir().geometry.surfaces[self.number].geometry
    }

    /// From where to where a spline goes.
    fn spans(&self) -> Option<[[f64; 2]; 2]> {
        let (spline, ..) = self.spline.as_ref()?;
        let span = |knots: &[f64], degree: u32| Some([*knots.get(degree as usize)?, *knots.get(knots.len().checked_sub(1 + degree as usize)?)?]);
        Some([span(spline.u_knots().as_slice(), spline.u_degree())?, span(spline.v_knots().as_slice(), spline.v_degree())?])
    }

    fn point(&self, at: Point2) -> Option<Point3> {
        Some(model_surface_point_by_id(EvaluationAdmission::Standard, self.index, &self.index.ir().geometry.surfaces[self.number].id, at.u, at.v).ok()?.get())
    }

    /// Where on a spline that point is, if it is one of its corners.
    fn corner(&self, point: Point3) -> Option<Point2> {
        let near = self.spline.as_ref()?.2.iter().filter(|(_, corner)| corner.distance(point) <= ENDS / 10.0).collect::<Vec<_>>();
        // (One that is several is where the spline closes.)
        if let [(at, _)] = near.as_slice() { Some(*at) } else { None }
    }

    /// The same for an edge's end, wherever it is.
    fn end(&mut self, point: Point3) -> Option<Point2> {
        let key = [point.x, point.y, point.z].map(f64::to_bits);
        if let Some(known) = self.ends.get(&key) {
            return *known;
        }
        let at = self.corner(point).or_else(|| self.found(point));
        self.ends.insert(key, at);
        at
    }

    /// Which way is out of it at a place.
    fn out(&self, at: Point2) -> Option<Vector3> {
        let id = &self.index.ir().geometry.surfaces[self.number].id;
        let there = model_surface_partials_by_id(EvaluationAdmission::Standard, self.index, id, at.u, at.v).ok()?;
        let normal = there.du.get().cross(there.dv.get());
        let by = 1.0 / normal.norm();
        by.is_finite().then(|| Vector3::new(normal.x * by, normal.y * by, normal.z * by))
    }

    /// Where on it that point is, if it is there at all.
    fn found(&mut self, point: Point3) -> Option<Point2> {
        let on = |found: Option<(Point2, Point3, Vector3)>| found.filter(|(_, on, _)| on.distance(point) <= ENDS).map(|(at, ..)| at);
        if let Some(at) = on(self.near(point, None)) {
            return Some(at);
        }
        // The search can stop at a side of the spline that is no nearer than
        // what is right beside it, so it starts again from all over.
        let (spline, _, _, grid) = self.spline.as_ref()?;
        let grid = grid.get_or_init(|| {
            let [u, v] = [spline.u_knots().as_slice(), spline.v_knots().as_slice()].map(|knots| {
                let mut all = knots.to_vec();
                all.dedup();
                all
            });
            let within = self.spans().unwrap_or_default();
            let inside = |all: Vec<f64>, [from, to]: [f64; 2]| all.into_iter().filter(|t| (from..=to).contains(t)).collect::<Vec<_>>();
            let (u, v) = (inside(u, within[0]), inside(v, within[1]));
            u.iter().flat_map(|u| v.iter().map(|v| Point2 { u: *u, v: *v })).filter_map(|at| Some((at, self.point(at)?))).collect()
        });
        let mut near: Vec<(f64, Point2)> = grid.iter().map(|(at, on)| (on.distance(point), *at)).collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        near.into_iter().take(6).find_map(|(_, seed)| on(self.near(point, Some(seed))))
    }

    /// The nearest place to a point, where that is, and which way is out of it.
    fn near(&mut self, point: Point3, seed: Option<Point2>) -> Option<(Point2, Point3, Vector3)> {
        let geometry = self.geometry();
        let (at, on, du, dv) = if let Some((_, cache, ..)) = &mut self.spline {
            let (at, on, along) = nurbs_surface_parameter_and_partials_near_point_cached(EvaluationAdmission::Standard, cache, point, seed).ok()??;
            let [du, dv] = along?;
            (at.get(), on.get(), du.get(), dv.get())
        } else {
            let at = analytic_surface_parameters(geometry, point)?.get();
            let id = &self.index.ir().geometry.surfaces[self.number].id;
            let there = model_surface_partials_by_id(EvaluationAdmission::Standard, self.index, id, at.u, at.v).ok()?;
            (at, there.point.get(), there.du.get(), there.dv.get())
        };
        let normal = du.cross(dv);
        let by = 1.0 / normal.norm();
        by.is_finite().then(|| (at, on, Vector3::new(normal.x * by, normal.y * by, normal.z * by)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::PI;
    use cadmpeg_ir::geometry::analytic::{CylinderSurface, PlaneSurface};
    use cadmpeg_ir::geometry::Surface;
    use cadmpeg_ir::ids::SurfaceId;

    #[test]
    fn follows_where_a_tube_and_a_slope_meet() {
        let (x, z) = (Vector3::new(1.0, 0.0, 0.0), Vector3::new(0.0, 0.0, 1.0));
        let part = 0.5f64.sqrt();
        let mut ir = CadIr::empty();
        for (id, made) in [
            ("test:model:surface#1", SolvedSurfaceGeometry::Cylinder(CylinderSurface::try_new(Point3::new(0.0, 0.0, 0.0), z, x, 5.0).unwrap())),
            ("test:model:surface#2", SolvedSurfaceGeometry::Plane(PlaneSurface::try_new(Point3::new(0.0, 0.0, 0.0), Vector3::new(-part, 0.0, part), Vector3::new(0.0, 1.0, 0.0)).unwrap())),
        ] {
            ir.geometry.surfaces.push(Surface { id: SurfaceId::mint(id.to_string()).unwrap(), geometry: SurfaceGeometry::Solved(made), source_object: None });
        }
        let at = |turn: f64| Point3::new(5.0 * turn.cos(), 5.0 * turn.sin(), 5.0 * turn.cos());
        let index = ModelIndex::new_model_only(&ir);
        let run = |end| Run { near: 0.001, fineness: 0.02, least: LEAST, last: false, ends: [at(0.2), end], between: &[] }.meeting(&mut [Place::new(&index, 0), Place::new(&index, 1)]);
        let line = run(at(2.6)).unwrap();
        assert!(line.len() > 16);
        for point in &line {
            assert!((point.x.hypot(point.y) - 5.0).abs() < 0.002 && (point.z - point.x).abs() < 0.002, "{point:?}");
            assert!(point.y > 0.9, "the short way round: {point:?}");
        }
        assert!(line.windows(2).all(|two| two[0].distance(two[1]) < 1.0));
        // One end that isn't on both leaves it unknown.
        assert!(run(Point3::new(0.0, 5.0, 3.0)).is_none());
    }

    #[test]
    fn looks_half_way_only_where_an_edge_can_bend() {
        let (a, b) = (Point3::new(0.0, 0.0, 0.0), Point3::new(2.0, 0.0, 0.0));
        let run = Run { near: 0.001, fineness: 0.02, least: LEAST, last: false, ends: [a, b], between: &[] };
        let nowhere = [Point2 { u: 0.0, v: 0.0 }; 2];
        let by = |turn: f64| Meets { at: nowhere, way: Some(Vector3::new(turn.cos(), turn.sin(), 0.0)) };
        // Straight, whichever way round the two faces are.
        assert!(run.straight(&by(0.0), &by(0.0), a, b));
        assert!(run.straight(&by(PI), &by(PI), a, b));
        // An arc, one that can have gone round, and one that isn't known.
        assert!(!run.straight(&by(0.2), &by(-0.2), a, b));
        assert!(!run.straight(&by(0.0), &by(PI), a, b));
        assert!(!run.straight(&by(0.0), &Meets { at: nowhere, way: None }, a, b));
        // One that only just leans could still be a long way off if it is long.
        let far = Point3::new(2000.0, 0.0, 0.0);
        assert!(run.straight(&by(0.001), &by(-0.001), a, b));
        assert!(!run.straight(&by(0.001), &by(-0.001), a, far));
    }

    #[test]
    fn takes_what_hardly_crosses_only_where_nothing_else_would() {
        let lean = 0.0016f64;
        let mut ir = CadIr::empty();
        for (id, normal) in [("test:model:surface#1", Vector3::new(1.0, 0.0, 0.0)), ("test:model:surface#2", Vector3::new(lean.cos(), lean.sin(), 0.0))] {
            let plane = PlaneSurface::try_new(Point3::new(0.0, 0.0, 0.0), normal, Vector3::new(0.0, 0.0, 1.0)).unwrap();
            ir.geometry.surfaces.push(Surface { id: SurfaceId::mint(id.to_string()).unwrap(), geometry: SurfaceGeometry::Solved(SolvedSurfaceGeometry::Plane(plane)), source_object: None });
        }
        let index = ModelIndex::new_model_only(&ir);
        // (Across the line that both are on, so that it runs a little off one.)
        let ends = [Point3::new(0.0, 0.0, 0.0), Point3::new(0.0, 0.2, 0.0)];
        let run = |last| Run { near: 0.0005, fineness: 0.01, least: LEAST, last, ends, between: &[] }.meeting(&mut [Place::new(&index, 0), Place::new(&index, 1)]);
        assert!(run(false).is_none());
        assert!(run(true).unwrap().iter().all(|point| point.x.abs() < 0.001 && (-1e-9..=0.2 + 1e-9).contains(&point.y)));
    }
}
