//! A body's exact shape written out as numbers, for exporting it, as
//! crates/fusion's shape.rs does; src/export/kernel-shape.js reads both.
//!
//! Lines, circles, ellipses, splines and the surfaces made of them are given
//! as they are. A curve where two surfaces meet, and the surface of a rolling
//! ball, have no formula, so those are splines through points on them.

use crate::blend::{Cover, Rolled};
use crate::*;

/// Kinds of curve and surface, as kernel-shape.js knows them.
const UNKNOWN: f64 = 0.0;
const LINE: f64 = 1.0;
const ELLIPSE: f64 = 2.0;
const SPLINE: f64 = 3.0;
const WHOLE_LINE: f64 = 5.0;
const PLANE: f64 = 1.0;
const CONE: f64 = 2.0;
const SPHERE: f64 = 3.0;
const TORUS: f64 = 4.0;
const SURFACE: f64 = 6.0;
const SWEPT: f64 = 7.0;
const SPUN: f64 = 8.0;
const OFFSET: f64 = 9.0;

fn put(out: &mut Vec<f64>, kind: f64, numbers: &[f64]) {
    out.extend([kind, numbers.len() as f64]);
    out.extend(numbers);
}

/// A smooth curve through points, of any number of values each: a cubic in
/// each gap, with its knots and control points.
struct Smooth {
    knots: Vec<f64>,
    points: Vec<Vec<f64>>,
}

/// How fast each value changes at each of `at`, from the points beside it.
pub(crate) fn slopes(at: &[f64], points: &[Vec<f64>], closed: bool) -> Vec<Vec<f64>> {
    let last = at.len() - 1;
    let step = |k: usize| -> (f64, Vec<f64>) {
        let h = at[k + 1] - at[k];
        (h, points[k + 1].iter().zip(&points[k]).map(|(b, a)| (b - a) / h).collect())
    };
    let between = |(h, d): (f64, Vec<f64>), (i, e): (f64, Vec<f64>)| -> Vec<f64> { d.iter().zip(&e).map(|(d, e)| (d * i + e * h) / (h + i)).collect() };
    if last == 1 {
        let d = step(0).1;
        return vec![d.clone(), d];
    }
    let mut out: Vec<Vec<f64>> = vec![Vec::new()];
    for k in 1..last {
        out.push(between(step(k - 1), step(k)));
    }
    if closed {
        let seam = between(step(last - 1), step(0));
        out[0] = seam.clone();
        out.push(seam);
    } else {
        // An end goes on bending as it does beside it.
        let on = |d: Vec<f64>, m: &[f64]| -> Vec<f64> { d.iter().zip(m).map(|(d, m)| 2.0 * d - m).collect() };
        out[0] = on(step(0).1, &out[1]);
        let end = on(step(last - 1).1, &out[last - 1]);
        out.push(end);
    }
    out
}

fn smooth(at: &[f64], points: &[Vec<f64>], closed: bool) -> Smooth {
    let slope = slopes(at, points, closed);
    let last = at.len() - 1;
    let beside = |k: usize, h: f64| -> Vec<f64> { points[k].iter().zip(&slope[k]).map(|(p, d)| p + d * h / 3.0).collect() };
    let mut knots = vec![at[0]; 4];
    let mut out = vec![points[0].clone()];
    for k in 0..last {
        let h = at[k + 1] - at[k];
        out.push(beside(k, h));
        out.push(beside(k + 1, -h));
        if k + 1 < last {
            knots.extend([at[k + 1]; 2]);
        }
    }
    out.push(points[last].clone());
    knots.extend([at[last]; 4]);
    Smooth { knots, points: out }
}

/// The points without any much closer to one beside it than to the next,
/// which say little of the way between them.
pub(crate) fn spread(points: &[V3]) -> Vec<V3> {
    let mut out: Vec<V3> = Vec::with_capacity(points.len());
    for (k, &p) in points.iter().enumerate() {
        if let (Some(&before), Some(&after)) = (out.last(), points.get(k + 1)) {
            let (a, b) = (distance3(before, p), distance3(p, after));
            let near = jmin(a, b);
            if near < 1e-9 || (near < 1e-5 && near < jmax(a, b) * 0.05) {
                continue;
            }
        }
        out.push(p);
    }
    out
}

/// A spline through points in space, and where its ends are.
fn put_through(out: &mut Vec<f64>, points: &[V3]) -> [f64; 2] {
    let points = spread(points);
    let (lengths, total) = lengths_of(&points);
    if points.len() < 2 || !(total > 0.0) {
        put(out, UNKNOWN, &[]);
        return [0.0, 1.0];
    }
    let closed = points.len() > 3 && meets(points[0], points[points.len() - 1]);
    let curve = smooth(&lengths, &points.iter().map(|p| p.to_vec()).collect::<Vec<_>>(), closed);
    let mut n = vec![3.0, curve.knots.len() as f64];
    n.extend(&curve.knots);
    for p in &curve.points {
        n.extend([p[0], p[1], p[2], 1.0]);
    }
    put(out, SPLINE, &n);
    [0.0, total]
}

fn put_spline(out: &mut Vec<f64>, spline: &SplineCurve) {
    let mut n = vec![spline.n.degree, spline.n.knots.len() as f64];
    n.extend(&spline.n.knots);
    for (p, w) in &spline.n.points {
        let p = v3_of(p);
        n.extend([p[0], p[1], p[2], *w]);
    }
    put(out, SPLINE, &n);
}

/// The whole of a curve that a surface is made from. `part` is the range of
/// it that is, where only some of it is.
fn put_whole(g: &Get, curve: Option<&Node>, part: Option<[f64; 2]>, out: &mut Vec<f64>) -> R<bool> {
    let sampled = |at: &CurveAt, [from, to]: [f64; 2], out: &mut Vec<f64>| -> R<bool> {
        let n = jmin(4096.0, jmax(48.0, at.samples(to - from))).ceil() as usize;
        let points = (0..=n).map(|k| at.at(from + (to - from) * k as f64 / n as f64)).collect::<R<Vec<_>>>()?;
        put_through(out, &points);
        Ok(true)
    };
    match curve_at(g, curve)? {
        Some(CurveAt::Line { pvec, direction }) => put(out, WHOLE_LINE, &[pvec, direction].concat()),
        Some(at @ CurveAt::Conic { .. }) if part.is_some_and(|[from, to]| to - from < TWO_PI - 1e-9) => return sampled(&at, part.unwrap(), out),
        Some(CurveAt::Conic { centre, x, y, a, b }) => put(out, ELLIPSE, &[centre, scale3(x, a), scale3(y, b)].concat()),
        Some(CurveAt::Spline(s)) => put_spline(out, &s),
        Some(at @ CurveAt::On { .. }) => {
            let CurveAt::On { flat, .. } = &at else { return Ok(false) };
            let range = part.unwrap_or([flat.lo, flat.hi]);
            return sampled(&at, range, out);
        }
        None => match whole_curve(g, curve)? {
            Some(points) if points.len() > 1 => {
                put_through(out, &points);
            }
            _ => return Ok(false),
        },
    }
    Ok(true)
}

/// A direction square to an axis that the face doesn't reach, or as few of
/// its edges as can be: a round surface is slit along it, and a reader has to
/// mend whatever crosses that.
fn aside(centre: V3, axis: V3, loops: &[Vec<V3>]) -> V3 {
    let x = across(axis);
    let y = cross3(axis, x);
    let mut angles = Vec::new();
    for ring in loops {
        let turns: Vec<f64> = ring
            .iter()
            .map(|&p| {
                let q = sub3(p, centre);
                unsafe { atan2(dot3(q, y), dot3(q, x)) }
            })
            .collect();
        let step = |k: usize| (turns[(k + 1) % turns.len()] - turns[k] + 3.0 * PI) % TWO_PI - PI;
        // (One that goes all the way round crosses it anywhere.)
        if (0..turns.len()).map(step).sum::<f64>().abs() < PI {
            angles.extend(turns);
        }
    }
    if angles.is_empty() {
        return x;
    }
    angles.sort_by(f64::total_cmp);
    let (mut at, mut gap) = (angles[angles.len() - 1], angles[0] + TWO_PI - angles[angles.len() - 1]);
    for pair in angles.windows(2) {
        if pair[1] - pair[0] > gap {
            (at, gap) = (pair[0], pair[1] - pair[0]);
        }
    }
    let middle = at + gap / 2.0;
    unsafe { add3(scale3(x, cos(middle)), scale3(y, sin(middle))) }
}

/// Whether a face's surface was written, and whether its outside is then its
/// other side, where the surface itself says.
type Written = R<Option<Option<bool>>>;

/// `loops` are points round the face, in metres, with its outside up.
fn put_surface(g: &Get, surface: Option<&Node>, loops: &[Vec<V3>], out: &mut Vec<f64>) -> Written {
    let f = &g.f;
    let Some(s) = surface else { return Ok(None) };
    let num = |field: u32| g.num(s, field).unwrap_or(f64::NAN);
    let v3 = |field: u32| g.v3(s, field).ok_or(Thrown("undefined"));
    if g.kind(s, b"PLANE") {
        put(out, PLANE, &[v3(f.pvec)?, v3(f.normal)?].concat());
    } else if g.kind(s, b"CYLINDER") || g.kind(s, b"CONE") {
        let axis = unit3(v3(f.axis)?);
        let round = g.kind(s, b"CYLINDER");
        let (sine, cosine) = if round { (0.0, 1.0) } else { (num(f.sin_half_angle), num(f.cos_half_angle)) };
        let (origin, radius) = if round { (v3(f.pvec)?, num(f.radius)) } else { let (o, r) = cone_from(g, s); (o.ok_or(Thrown("a cone has no place"))?, r) };
        let mut n = [origin, axis, scale3(aside(origin, axis, loops), radius)].concat();
        n.extend([if cosine < 0.0 { -sine } else { sine }, cosine.abs(), 1.0]);
        put(out, CONE, &n);
    } else if g.kind(s, b"SPHERE") {
        let c = v3(f.centre)?;
        put(out, SPHERE, &[c[0], c[1], c[2], num(f.radius).abs()]);
    } else if g.kind(s, b"TORUS") {
        let axis = unit3(v3(f.axis)?);
        let mut n = [v3(f.centre)?, axis].concat();
        n.extend([num(f.major_radius), num(f.minor_radius).abs()]);
        n.extend(aside(v3(f.centre)?, axis, loops));
        put(out, TORUS, &n);
    } else if g.kind(s, b"B_SURFACE") {
        let Some(sp) = spline_of(g, s) else { return Ok(None) };
        let mut n = vec![0.0];
        n.extend(part::spline_numbers(sp.du, sp.dv, &sp.ku, &sp.kv, &sp.rows));
        put(out, SURFACE, &n);
    } else if g.kind(s, b"SWEPT_SURF") {
        put(out, SWEPT, &v3(f.sweep)?);
        if !put_whole(g, g.at(s, f.section), None, out)? {
            return Ok(None);
        }
    } else if g.kind(s, b"SPUN_SURF") {
        let part = match (g.num(s, f.start_param), g.num(s, f.end_param), g.v3(s, f.start), g.v3(s, f.end), curve_at(g, g.at(s, f.profile))?) {
            (Some(from), Some(to), Some(a), Some(b), Some(curve)) if from < to && meets(curve.at(from)?, a) && meets(curve.at(to)?, b) => Some([from, to]),
            _ => None,
        };
        put(out, SPUN, &[v3(f.base)?, unit3(v3(f.axis)?)].concat());
        if !put_whole(g, g.at(s, f.profile), part, out)? {
            return Ok(None);
        }
    } else if g.kind(s, b"OFFSET_SURF") {
        let Some(under) = g.at(s, f.surface) else { return Ok(None) };
        if let Some(moved) = offset_plain(g, s, under)? {
            return put_surface(g, Some(&moved), loops, out);
        }
        let FaceSurface::Make(make) = face_surface(g, Some(under))? else { return Ok(None) };
        let loops_cm: Vec<Vec<V3>> = loops.iter().map(|ring| ring.iter().map(|&p| scale3(p, CM)).collect()).collect();
        let d = num(f.offset) * natural_sign(g, under);
        let way = make(&loops_cm).and_then(|face| offset_way(&face, &loops_cm, d));
        forget_surfaces();
        let Some(way) = way else { return Ok(None) };
        put(out, OFFSET, &[way]);
        return put_surface(g, Some(under), loops, out);
    } else if g.kind(s, b"BLENDED_EDGE") {
        return put_blend(g, s, loops, out);
    } else {
        return Ok(None);
    }
    Ok(Some(None))
}

/// The surface of a ball rolled along a spine, by the part of it that the
/// face covers.
fn put_blend(g: &Get, surface: &Node, loops: &[Vec<V3>], out: &mut Vec<f64>) -> Written {
    let f = &g.f;
    let Some(spine) = whole_curve(g, g.at(surface, f.spine))? else { return Ok(None) };
    let radius = g.nums(surface, f.range).and_then(|r| r.first().copied()).unwrap_or(0.0).abs();
    let spine = spread(&spine);
    if spine.len() < 2 || !(radius > 0.0) || loops.iter().all(|ring| ring.is_empty()) {
        return Ok(None);
    }
    let rolled = Rolled::new(spine, Some((loops, radius)));
    let Some(Cover { low, sweep, outward }) = rolled.cover(loops) else { return Ok(None) };
    if sweep > TWO_PI - 0.1 {
        return Ok(None);
    }
    // (With a little to spare at each side.)
    let margin = jmin((TWO_PI - sweep) * 0.25, 0.02);
    let (low, sweep) = (low - margin, sweep + margin * 2.0);
    let Rolled { spine, at, ways, frame, closed } = rolled;
    let last = spine.len() - 1;
    // Arcs of at most a quarter turn, each a middle point and an end.
    let arcs = jmax(1.0, (sweep / (PI / 2.0)).ceil());
    let half = sweep / arcs / 2.0;
    let count = arcs as usize * 2 + 1;
    let wide = unsafe { 1.0 / cos(half) };
    let mut columns: Vec<Vec<(V3, f64)>> = Vec::new();
    let mut knots = Vec::new();
    for j in 0..count {
        let (reach, weight) = if j % 2 == 1 { (radius * wide, 1.0 / wide) } else { (radius, 1.0) };
        let angle = low + half * j as f64;
        let row: Vec<Vec<f64>> = (0..=last)
            .map(|k| {
                let y = cross3(ways[k], frame[k]);
                unsafe { add3(spine[k], add3(scale3(frame[k], reach * cos(angle)), scale3(y, reach * sin(angle)))).to_vec() }
            })
            .collect();
        let line = smooth(&at, &row, closed);
        columns.push(line.points.iter().map(|p| (v3_of(p), weight)).collect());
        knots = line.knots;
    }
    let mut round = vec![0.0; 3];
    for k in 1..arcs as usize {
        round.extend([k as f64; 2]);
    }
    round.extend([arcs; 3]);
    // (Round first, then along: its own normal is then away from the spine.)
    let mut n = vec![0.0];
    n.extend(part::spline_numbers(2.0, 3.0, &round, &knots, &columns));
    put(out, SURFACE, &n);
    Ok(Some(Some(outward < 0.0)))
}

/// What is gathered of the body being written.
#[derive(Default)]
struct Parts {
    vertices: Vec<V3>,
    vertex_at: HashMap<u64, usize>,
    edges: Vec<f64>,
    edge_at: HashMap<u64, usize>,
    runs: Vec<Vec<V3>>,
}

impl Parts {
    fn place(&mut self, p: V3) -> usize {
        self.vertices.push(p);
        self.vertices.len() - 1
    }

    fn vertex(&mut self, g: &Get, vertex: Option<f64>) -> Option<usize> {
        let place = point_of(g, vertex)?;
        let k = key(vertex?);
        if let Some(&at) = self.vertex_at.get(&k) {
            return Some(at);
        }
        let at = self.place(place);
        self.vertex_at.insert(k, at);
        Some(at)
    }

    fn edge(&mut self, g: &Get, index: f64) -> usize {
        if let Some(&at) = self.edge_at.get(&key(index)) {
            return at;
        }
        let node = g.node(Some(index));
        let run = edge_run(g, node).ok().flatten();
        let ends = node.map_or([None, None], |e| edge_ends(g, e));
        let points = run.as_ref().map(|r| r.points.clone()).unwrap_or_default();
        let [a, b] = match (self.vertex(g, ends[0]), self.vertex(g, ends[1])) {
            (Some(a), Some(b)) => [a, b],
            // One with no vertices goes once round from where it starts.
            _ => [self.place(points.first().copied().unwrap_or([0.0; 3])); 2],
        };
        let mut curve = Vec::new();
        let [from, to] = match run.map(|r| r.along) {
            Some(Along::Line) => {
                put(&mut curve, LINE, &[]);
                [0.0, 1.0]
            }
            Some(Along::Conic { centre, x, y, from, to }) => {
                put(&mut curve, ELLIPSE, &[centre, x, y].concat());
                [from, to]
            }
            Some(Along::Spline { spline, from, to }) => {
                put_spline(&mut curve, &spline);
                [from, to]
            }
            Some(Along::Points) if points.len() > 2 => put_through(&mut curve, &points),
            // (One known only by its ends is as good as straight.)
            Some(Along::Points) if points.len() == 2 => {
                put(&mut curve, LINE, &[]);
                [0.0, 1.0]
            }
            _ => {
                put(&mut curve, UNKNOWN, &[]);
                [0.0, 1.0]
            }
        };
        self.edges.extend([a as f64, b as f64, from, to]);
        self.edges.extend(curve);
        self.runs.push(points);
        self.edge_at.insert(key(index), self.runs.len() - 1);
        self.runs.len() - 1
    }
}

/// The `k`-th of the bodies that mesh_bodies gives, or None for one there
/// isn't.
pub fn body_shape(nodes: &Nodes, names: &mut Names, k: usize) -> R<Option<Vec<f64>>> {
    let g = Get { nodes, f: F::new(names), fine: true };
    let f = &g.f;
    let mut bodies: Vec<u64> = Vec::new();
    let mut parts = Parts::default();
    // Each shell's lump, faces and how large it is, in the order first met.
    struct Shell {
        shell: u64,
        lump: u64,
        faces: usize,
        numbers: Vec<f64>,
        box_: [V3; 2],
    }
    let mut shells: Vec<Shell> = Vec::new();
    for (_, face) in nodes.iter() {
        if !g.kind(face, b"FACE") {
            continue;
        }
        let Some(body) = face_body(&g, face).map(key) else { continue };
        if !bodies.contains(&body) {
            bodies.push(body);
        }
        if bodies.get(k) != Some(&body) {
            continue;
        }
        let turned = face_turned(&g, face);
        // The shell on its solid's side; a sheet's faces are one.
        let side = g.num(face, if turned { f.front_shell } else { f.shell });
        let region = g.node(side).filter(|s| g.at(s, f.region).is_some_and(|r| g.is(r, f.own_type, b"S"))).and_then(|s| g.num(s, f.region));
        let (shell, lump) = match (side, region) {
            (Some(shell), Some(region)) => (key(shell), key(region)),
            _ => (u64::MAX, u64::MAX),
        };
        let loops = face_loops(&g, face, turned, &mut |e| parts.edge(&g, e));
        let mut rings: Vec<Vec<V3>> = Vec::new();
        for ring in &loops {
            let mut points = Vec::new();
            for &(e, along) in ring {
                let run = &parts.runs[e as usize];
                let most = run.len().saturating_sub(1);
                if along {
                    points.extend(&run[..most]);
                } else {
                    points.extend(run.iter().rev().take(most));
                }
            }
            rings.push(points);
        }
        let mut surface = Vec::new();
        let written = put_surface(&g, g.at(face, f.surface), &rings, &mut surface)?;
        let against = written.flatten().unwrap_or_else(|| face_inward(&g, face, turned));
        if written.is_none() {
            surface.clear();
            put(&mut surface, UNKNOWN, &[]);
        }
        let found = shells.iter().position(|s| s.shell == shell).unwrap_or_else(|| {
            shells.push(Shell { shell, lump, faces: 0, numbers: Vec::new(), box_: [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]] });
            shells.len() - 1
        });
        // A loop at a point, such as a cone's tip, is an edge with no length.
        let mut listed = Vec::new();
        let mut lp = g.at(face, f.lp);
        for ring in loops {
            let mut ring = ring;
            if ring.is_empty() {
                let tip = lp.and_then(|l| g.at(l, f.halfedge)).and_then(|fin| parts.vertex(&g, g.num(fin, f.vertex)));
                if let Some(at) = tip {
                    parts.edges.extend([at as f64, at as f64, 0.0, 1.0]);
                    put(&mut parts.edges, LINE, &[]);
                    parts.runs.push(vec![parts.vertices[at]]);
                    ring.push(((parts.runs.len() - 1) as f64, true));
                }
            }
            if !ring.is_empty() {
                listed.push(ring);
            }
            lp = lp.and_then(|l| g.at(l, f.next));
        }
        let s = &mut shells[found];
        s.faces += 1;
        s.numbers.push(against as u8 as f64);
        s.numbers.extend(&surface);
        s.numbers.push(listed.len() as f64);
        for ring in &listed {
            s.numbers.push(ring.len() as f64);
            for &(e, along) in ring {
                s.numbers.extend([e, !along as u8 as f64]);
            }
        }
        let mut reach = |p: V3| {
            for k in 0..3 {
                s.box_[0][k] = jmin(s.box_[0][k], p[k]);
                s.box_[1][k] = jmax(s.box_[1][k], p[k]);
            }
        };
        rings.iter().flatten().for_each(|&p| reach(p));
        // A whole ball or ring has no edges.
        if let (true, Some(of)) = (listed.is_empty(), g.at(face, f.surface)) {
            if let Some(c) = g.v3(of, f.centre) {
                let r = [f.radius, f.major_radius, f.minor_radius].iter().filter_map(|&k| g.num(of, k)).map(f64::abs).sum();
                reach(add3(c, [r; 3]));
                reach(sub3(c, [r; 3]));
            }
        }
    }
    if shells.is_empty() {
        return Ok(None);
    }
    // A lump's outside goes before the hollows in it.
    let mut lumps: Vec<u64> = Vec::new();
    for s in &shells {
        if !lumps.contains(&s.lump) {
            lumps.push(s.lump);
        }
    }
    shells.sort_by(|a, b| {
        let lump = |s: &Shell| lumps.iter().position(|&l| l == s.lump);
        let size = |s: &Shell| distance3(s.box_[0], s.box_[1]);
        lump(a).cmp(&lump(b)).then(size(b).total_cmp(&size(a)))
    });
    // As it is, but in centimetres.
    let mut out = vec![1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, CM];
    out.push(parts.vertices.len() as f64);
    out.extend(parts.vertices.iter().flatten());
    out.push(parts.runs.len() as f64);
    out.extend(&parts.edges);
    out.push(shells.len() as f64);
    for s in &shells {
        out.extend([lumps.iter().position(|&l| l == s.lump).unwrap_or(0) as f64, s.faces as f64]);
        out.extend(&s.numbers);
    }
    // Last, how far its edges can be from the faces they are between, if any
    // says: a part brought in from elsewhere may only fit that well.
    let loose = parts.edge_at.keys().filter_map(|&k| g.node(Some(f64::from_bits(k))).and_then(|e| g.num(e, f.tolerance))).fold(0.0, jmax);
    if loose > 0.0 && loose.is_finite() {
        out.push(loose);
    }
    Ok(Some(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Made {
        names: Names,
        nodes: Nodes,
    }

    impl Made {
        fn put(&mut self, k: f64, kind: &str, fields: &[(&str, Val)]) {
            let mut node = Node { fields: Vec::new() };
            let own = names_type(&mut self.names);
            node.set(own, Val::Str(kind.as_bytes().to_vec()));
            for (name, value) in fields {
                node.set(self.names.id(name.as_bytes()), value.clone());
            }
            self.nodes.set(k, Rc::new(node));
        }
    }

    fn text(s: &str) -> Val {
        Val::Str(s.as_bytes().to_vec())
    }
    fn at(k: f64) -> Val {
        Val::Num(k)
    }
    fn place(p: V3) -> Val {
        Val::Nums(p.to_vec())
    }

    /// A rod of radius 1 cm and length 2 cm, in metres: two caps and a side,
    /// whose two round edges have no vertices.
    fn rod() -> Made {
        let mut m = Made { names: new_names(), nodes: Nodes { order: Vec::new(), at: HashMap::new() } };
        m.put(1.0, "BODY", &[]);
        m.put(2.0, "REGION", &[("body", at(1.0))]);
        let solid = m.names.id(b"type");
        let mut region = m.nodes.get(2.0).unwrap().clone();
        region.set(solid, text("S"));
        region.set(m.names.id(b"body"), at(1.0));
        m.nodes.set(2.0, Rc::new(region));
        m.put(3.0, "SHELL", &[("region", at(2.0))]);
        let (x, z) = ([1.0, 0.0, 0.0], [0.0, 0.0, 1.0]);
        for (k, height) in [(10.0, 0.0), (20.0, 0.02)] {
            m.put(k, "CIRCLE", &[("sense", text("+")), ("centre", place([0.0, 0.0, height])), ("normal", place(z)), ("x_axis", place(x)), ("radius", at(0.01))]);
            m.put(k + 1.0, "EDGE", &[("curve", at(k)), ("halfedge", at(k + 2.0))]);
            // One side of the edge goes along it, the other back.
            m.put(k + 2.0, "HALFEDGE", &[("sense", text("+")), ("edge", at(k + 1.0)), ("forward", at(k + 2.0)), ("other", at(k + 3.0))]);
            m.put(k + 3.0, "HALFEDGE", &[("sense", text("-")), ("edge", at(k + 1.0)), ("forward", at(k + 3.0)), ("other", at(k + 2.0))]);
        }
        m.put(30.0, "PLANE", &[("sense", text("+")), ("pvec", place([0.0; 3])), ("normal", place([0.0, 0.0, -1.0])), ("x_axis", place(x))]);
        m.put(31.0, "PLANE", &[("sense", text("+")), ("pvec", place([0.0, 0.0, 0.02])), ("normal", place(z)), ("x_axis", place(x))]);
        m.put(32.0, "CYLINDER", &[("sense", text("+")), ("pvec", place([0.0; 3])), ("axis", place(z)), ("radius", at(0.01)), ("x_axis", place(x))]);
        m.put(40.0, "LOOP", &[("halfedge", at(13.0))]);
        m.put(41.0, "LOOP", &[("halfedge", at(22.0))]);
        m.put(42.0, "LOOP", &[("halfedge", at(12.0)), ("next", at(43.0))]);
        m.put(43.0, "LOOP", &[("halfedge", at(23.0))]);
        for k in 0..3 {
            let k = k as f64;
            m.put(50.0 + k, "FACE", &[("sense", text("+")), ("shell", at(3.0)), ("surface", at(30.0 + k)), ("loop", at(40.0 + k))]);
        }
        m
    }

    #[test]
    fn a_cone_given_from_its_tip_is_drawn() {
        let mut m = rod();
        let half = std::f64::consts::FRAC_1_SQRT_2;
        // Its far end is three times as wide, so its tip is 1 cm below it.
        m.put(20.0, "CIRCLE", &[("sense", text("+")), ("centre", place([0.0, 0.0, 0.02])), ("normal", place([0.0, 0.0, 1.0])), ("x_axis", place([1.0, 0.0, 0.0])), ("radius", at(0.03))]);
        let tip = [("sense", text("+")), ("pvec", place([0.0, 0.0, -0.01])), ("axis", place([0.0, 0.0, 1.0])), ("radius", at(0.0)), ("sin_half_angle", at(half)), ("cos_half_angle", at(half)), ("x_axis", place([1.0, 0.0, 0.0]))];
        m.put(32.0, "CONE", &tip);
        let found = mesh_bodies(&m.nodes, &mut m.names).ok().unwrap();
        assert_eq!(found[0].face_nodes, [50.0, 51.0, 52.0]);
        let from = found[0].mesh.face_starts[2] as usize * 9;
        let area: f64 = found[0].mesh.triangles[from..].chunks_exact(9).map(|t| {
            let at = |k: usize| [t[k] as f64, t[k + 1] as f64, t[k + 2] as f64];
            length3(cross3(sub3(at(3), at(0)), sub3(at(6), at(0)))) / 2.0
        }).sum();
        let wanted = PI * (1.0 + 3.0) * 2.0 * 2f64.sqrt();
        assert!((area / wanted - 1.0).abs() < 0.01, "{area} isn't {wanted}");
    }

    #[test]
    fn a_rod_is_its_circles_planes_and_cylinder() {
        let mut m = rod();
        let n = body_shape(&m.nodes, &mut m.names, 0).ok().flatten().unwrap();
        // Its numbers are in metres, and what puts them in centimetres first.
        assert_eq!(n[0], 1.0);
        assert_eq!(n[13], CM);
        // Each edge starts and ends at one made-up vertex.
        assert_eq!(n[14], 2.0);
        assert_eq!(n[21], 2.0);
        assert_eq!(&n[22..24], &[0.0, 0.0]);
        assert!((n[25] - n[24] - TWO_PI).abs() < 1e-12);
        assert_eq!(n[26], ELLIPSE);
        // Two edges of 4 numbers, a kind, a count and 9 more.
        let shells = 22 + 2 * (4 + 2 + 9);
        assert_eq!(&n[shells..shells + 3], &[1.0, 0.0, 3.0]);
        assert!(body_shape(&m.nodes, &mut m.names, 1).ok().unwrap().is_none());
    }

    #[test]
    fn a_smooth_curve_goes_through_its_points_and_little_astray() {
        let ring: Vec<Vec<f64>> = (0..=24).map(|k| (k as f64 * TWO_PI / 24.0).sin_cos()).map(|(s, c)| vec![c, s, 0.0]).collect();
        let at: Vec<f64> = (0..=24).map(|k| k as f64).collect();
        let curve = smooth(&at, &ring, true);
        assert_eq!(curve.knots.len(), curve.points.len() + 4);
        let points: Vec<(Vec<f64>, f64)> = curve.points.iter().map(|p| (p.clone(), 1.0)).collect();
        for k in 0..240 {
            let p = de_boor(3.0, &curve.knots, &points, k as f64 / 10.0).ok().unwrap();
            assert!((p[0].hypot(p[1]) - 1.0).abs() < 3e-4);
        }
    }

    #[test]
    fn a_round_surface_is_slit_away_from_its_edges() {
        // A hole on the side that faces x.
        let hole: Vec<V3> = (0..16).map(|k| (k as f64 * TWO_PI / 16.0).sin_cos()).map(|(s, c)| [1.0, 0.3 * c, 0.3 * s]).collect();
        let slit = aside([0.0; 3], [0.0, 0.0, 1.0], &[hole]);
        assert!(slit[0] < -0.99);
    }

    #[test]
    fn an_edge_leaves_a_touching_place_by_the_right_end() {
        // A ring whose chart stops 20 millionths of a metre short of closing.
        let mut m = Made { names: new_names(), nodes: Nodes { order: Vec::new(), at: HashMap::new() } };
        let on = |t: f64| [0.01 * t.cos(), 0.01 * t.sin(), 0.0];
        let points = (0..=40).map(|k| Val::Nums(on(0.001 + (TWO_PI - 0.002) * k as f64 / 40.0).to_vec())).collect();
        m.put(1.0, "CHART", &[("hvec", Val::List(points))]);
        m.put(2.0, "INTERSECTION", &[("sense", text("+")), ("chart", at(1.0))]);
        let g = Get { nodes: &m.nodes, f: F::new(&mut m.names), fine: true };
        // From there to a quarter of the way round, each way.
        for (along, wanted) in [(true, PI / 2.0), (false, PI * 1.5)] {
            for touch in [on(0.0005), on(-0.0005)] {
                let run = curve_run(&g, g.node(Some(2.0)), Some(touch), Some(on(PI / 2.0)), along).ok().flatten().unwrap();
                let long = lengths_of(&run.points).1 / 0.01;
                assert!((long - wanted).abs() < 0.02, "{long} isn't {wanted}");
            }
        }
    }

    #[test]
    fn a_body_says_how_loosely_its_edges_fit() {
        let mut m = rod();
        let plain = body_shape(&m.nodes, &mut m.names, 0).ok().flatten().unwrap();
        m.put(21.0, "EDGE", &[("curve", at(20.0)), ("halfedge", at(22.0)), ("tolerance", at(3e-5))]);
        let loose = body_shape(&m.nodes, &mut m.names, 0).ok().flatten().unwrap();
        assert_eq!(loose[..plain.len()], plain);
        assert_eq!(loose[plain.len()..], [3e-5]);
    }
}
