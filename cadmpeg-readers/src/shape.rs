//! The exact shape of a body that cadmpeg read, as the numbers that
//! src/export/kernel-shape.js takes: the same that Fusion's and Parasolid's
//! come as. A curve or surface that they have no kind for is a 0.

use std::collections::HashMap;

use cadmpeg_ir::geometry::procedural_surfaces::ProceduralSurfaceDefinition;
use cadmpeg_ir::geometry::{Curve, CurveGeometry, ProceduralSurface, SolvedCurveGeometry, SolvedSurfaceGeometry, Surface, SurfaceGeometry};
use cadmpeg_ir::ids::{BodyId, CurveId, EdgeId, ProceduralSurfaceId, SurfaceId, VertexId};
use cadmpeg_ir::math::{Point3, Vector3};
use cadmpeg_ir::topology::{Coedge, Edge, Face, Loop, LoopBoundary, Region, Sense};
use cadmpeg_ir::scalar::OrthonormalFrame3;
use cadmpeg_ir::CadIr;

/// Millimetres to centimetres.
const CM: f64 = 0.1;
const TURN: f64 = std::f64::consts::TAU;

/// Where a document's things are, by what they are called.
pub struct Places<'a> {
    pub points: HashMap<&'a str, Point3>,
    pub edges: HashMap<&'a EdgeId, &'a Edge>,
    pub curves: HashMap<&'a CurveId, &'a Curve>,
    pub surfaces: HashMap<&'a SurfaceId, &'a Surface>,
    pub constructions: HashMap<&'a ProceduralSurfaceId, &'a ProceduralSurface>,
    pub coedges: HashMap<&'a str, &'a Coedge>,
    pub loops: HashMap<&'a str, &'a Loop>,
    pub faces: HashMap<&'a str, Vec<&'a Face>>,
    pub regions: HashMap<&'a BodyId, Vec<&'a Region>>,
}

impl<'a> Places<'a> {
    pub fn of(ir: &'a CadIr) -> Self {
        let g = &ir.geometry;
        let points: HashMap<_, _> = g.points.iter().map(|one| (&one.id, one.position().get())).collect();
        let mut faces: HashMap<&str, Vec<&Face>> = HashMap::new();
        for face in &g.faces {
            faces.entry(face.shell.as_str()).or_default().push(face);
        }
        let mut regions: HashMap<&BodyId, Vec<&Region>> = HashMap::new();
        for region in &g.regions {
            regions.entry(&region.body).or_default().push(region);
        }
        Self {
            points: g.vertices.iter().filter_map(|one| Some((one.id.as_str(), *points.get(&one.point)?))).collect(),
            edges: g.edges.iter().map(|one| (&one.id, one)).collect(),
            curves: g.curves.iter().map(|one| (&one.id, one)).collect(),
            surfaces: g.surfaces.iter().map(|one| (&one.id, one)).collect(),
            constructions: g.procedural_surfaces.iter().map(|one| (&one.id, one)).collect(),
            coedges: g.coedges.iter().map(|one| (one.id.as_str(), one)).collect(),
            loops: g.loops.iter().map(|one| (one.id.as_str(), one)).collect(),
            faces,
            regions,
        }
    }

    pub fn curve(&self, id: &CurveId) -> Option<&'a SolvedCurveGeometry> {
        solved(&self.curves.get(id)?.geometry)
    }

    /// A body's faces, shell by shell.
    pub fn faces_of(&self, body: &BodyId) -> impl Iterator<Item = &'a Face> + '_ {
        self.regions.get(body).into_iter().flatten().flat_map(|region| region.stated_shells()).flat_map(|shell| self.faces.get(shell.as_str()).into_iter().flatten().copied())
    }
}

fn solved(curve: &CurveGeometry) -> Option<&SolvedCurveGeometry> {
    match curve {
        CurveGeometry::Solved(solved) => Some(solved),
        CurveGeometry::Procedural { cache, .. } => cache.as_ref(),
    }
}

fn point(out: &mut Vec<f64>, p: Point3) {
    out.extend([p.x, p.y, p.z]);
}
fn vector(out: &mut Vec<f64>, v: Vector3, by: f64) {
    out.extend([v.x * by, v.y * by, v.z * by]);
}
/// A kind, how many numbers it has, and those.
fn put(out: &mut Vec<f64>, kind: f64, fill: impl FnOnce(&mut Vec<f64>)) {
    out.extend([kind, 0.0]);
    let at = out.len();
    fill(out);
    out[at - 1] = (out.len() - at) as f64;
}
/// A frame's x and y directions.
fn across(frame: &OrthonormalFrame3) -> (Vector3, Vector3, Vector3) {
    let z = *frame.axis().as_raw();
    let x = *frame.reference().as_raw();
    (x, z.cross(x), z)
}

/// A circle's or an ellipse's middle, and its two radii with their directions.
fn round(curve: &SolvedCurveGeometry) -> Option<(Point3, Vector3, Vector3)> {
    let (centre, frame, r, s) = match curve {
        SolvedCurveGeometry::Circle(circle) => (circle.center().get(), circle.frame(), circle.radius().get(), circle.radius().get()),
        SolvedCurveGeometry::Ellipse(ellipse) => (ellipse.center().get(), ellipse.frame(), ellipse.major_radius().get(), ellipse.minor_radius().get()),
        _ => return None,
    };
    let (x, y, _) = across(frame);
    let by = |v: Vector3, k: f64| Vector3::new(v.x * k, v.y * k, v.z * k);
    Some((centre, by(x, r), by(y, s)))
}

/// A curve, `whole` where a surface is made from it and not an edge's run.
fn curve(out: &mut Vec<f64>, geometry: Option<&SolvedCurveGeometry>, whole: bool) {
    match geometry {
        Some(SolvedCurveGeometry::Line(line)) if whole => put(out, 5.0, |out| {
            point(out, line.origin().get());
            vector(out, *line.direction().as_raw(), 1.0);
        }),
        Some(SolvedCurveGeometry::Line(_)) => put(out, 1.0, |_| {}),
        Some(SolvedCurveGeometry::Nurbs(spline)) => put(out, 3.0, |out| {
            out.extend([f64::from(spline.degree()), spline.knots().as_slice().len() as f64]);
            out.extend(spline.knots().as_slice());
            for (p, weight) in spline.weighted_poles() {
                point(out, p);
                out.push(weight);
            }
        }),
        Some(other) => match round(other) {
            Some((centre, major, minor)) => put(out, 2.0, |out| {
                point(out, centre);
                vector(out, major, 1.0);
                vector(out, minor, 1.0);
            }),
            None => put(out, 0.0, |_| {}),
        },
        None => put(out, 0.0, |_| {}),
    }
}

/// A surface, and whether it faces the other way from what cadmpeg gives it.
fn surface(out: &mut Vec<f64>, places: &Places, id: &SurfaceId, deep: usize) -> bool {
    let unknown = |out: &mut Vec<f64>| {
        put(out, 0.0, |_| {});
        false
    };
    let Some(one) = places.surfaces.get(id) else { return unknown(out) };
    let geometry = match &one.geometry {
        SurfaceGeometry::Solved(solved) => solved,
        SurfaceGeometry::Procedural { cache: Some(solved), .. } => solved,
        SurfaceGeometry::Procedural { construction, cache: None } => {
            if deep > 4 {
                return unknown(out);
            }
            return match places.constructions.get(construction).map(|made| made.definition()) {
                Some(ProceduralSurfaceDefinition::Extrusion(made)) => {
                    put(out, 7.0, |out| vector(out, made.direction().get(), 1.0));
                    curve(out, places.curve(made.directrix()), true);
                    false
                }
                Some(ProceduralSurfaceDefinition::Revolution(made)) => {
                    put(out, 8.0, |out| {
                        point(out, made.axis_origin().get());
                        vector(out, *made.axis_direction().as_raw(), 1.0);
                    });
                    curve(out, places.curve(made.directrix()), true);
                    // (kernel-shape.js takes one that goes along the curve first.)
                    *made.transposed()
                }
                Some(ProceduralSurfaceDefinition::Offset(made)) => {
                    let at = out.len() + 2;
                    put(out, 9.0, |out| out.push(made.distance().get()));
                    let other = surface(out, places, made.support(), deep + 1);
                    if other {
                        out[at] = -out[at];
                    }
                    other
                }
                _ => unknown(out),
            };
        }
    };
    match geometry {
        SolvedSurfaceGeometry::Plane(plane) => put(out, 1.0, |out| {
            point(out, plane.origin().get());
            vector(out, *plane.frame().axis().as_raw(), 1.0);
        }),
        SolvedSurfaceGeometry::Cylinder(one) => put(out, 2.0, |out| {
            let (x, _, z) = across(one.frame());
            point(out, one.origin().get());
            vector(out, z, 1.0);
            vector(out, x, one.radius().get());
            out.extend([0.0, 1.0, 1.0]);
        }),
        SolvedSurfaceGeometry::Cone(one) => put(out, 2.0, |out| {
            let (x, _, z) = across(one.frame());
            let (sine, cosine) = one.half_angle().get().sin_cos();
            let mut centre = one.origin().get();
            let mut radius = one.radius().get();
            // One given from its tip is given from a little further on.
            if radius < 1e-3 {
                let up = if sine * cosine < 0.0 { -1.0 } else { 1.0 };
                centre = Point3::new(centre.x + z.x * up, centre.y + z.y * up, centre.z + z.z * up);
                radius += (sine / cosine).abs();
            }
            point(out, centre);
            vector(out, z, 1.0);
            vector(out, x, radius);
            out.extend([sine, cosine, one.ratio().get()]);
        }),
        SolvedSurfaceGeometry::Sphere(one) => put(out, 3.0, |out| {
            point(out, one.center().get());
            out.push(one.radius().get());
        }),
        SolvedSurfaceGeometry::Torus(one) => put(out, 4.0, |out| {
            let (x, _, z) = across(one.frame());
            point(out, one.center().get());
            vector(out, z, 1.0);
            out.extend([one.major_radius().get(), one.minor_radius().get()]);
            vector(out, x, 1.0);
        }),
        SolvedSurfaceGeometry::Nurbs(one) => put(out, 6.0, |out| {
            out.extend([f64::from(u8::from(one.normal_reversed())), f64::from(one.u_degree()), f64::from(one.v_degree())]);
            for knots in [one.u_knots(), one.v_knots()] {
                out.push(knots.as_slice().len() as f64);
                out.extend(knots.as_slice());
            }
            out.extend([one.u_count() as f64, one.v_count() as f64]);
            for u in 0..one.u_count() {
                for v in 0..one.v_count() {
                    point(out, one.pole(u, v).map_or(Point3::new(f64::NAN, 0.0, 0.0), |p| p.get()));
                    out.extend([one.weight(u, v).map_or(1.0, |weight| weight.get()), 0.0]);
                }
            }
        }),
        _ => return unknown(out),
    }
    false
}

/// Where on its curve an edge starts and stops.
pub fn run(edge: &Edge, geometry: Option<&SolvedCurveGeometry>, ends: Option<(Point3, Point3)>) -> (f64, f64) {
    if let Some(range) = edge.carrier.param_range() {
        let [a, b] = range.get();
        return (a, b);
    }
    let Some(geometry) = geometry else { return (0.0, 0.0) };
    if let (Some((centre, major, minor)), Some((a, b))) = (round(geometry), ends) {
        let angle = |p: Point3| {
            let q = Vector3::new(p.x - centre.x, p.y - centre.y, p.z - centre.z);
            (q.dot(minor) / minor.dot(minor)).atan2(q.dot(major) / major.dot(major))
        };
        let (from, to) = (angle(a), angle(b));
        let turn = (to - from).rem_euclid(TURN);
        return (from, from + if turn < 1e-9 { TURN } else { turn });
    }
    geometry.closed_traversal_range().map_or((0.0, 1.0), |range| {
        let [a, b] = range.endpoints();
        (a, b)
    })
}

/// A body's corners and edges, numbered as its faces come to them.
#[derive(Default)]
struct Outline<'a> {
    corners: HashMap<&'a str, usize>,
    corner_list: Vec<Point3>,
    edges: HashMap<&'a EdgeId, usize>,
    edge_count: usize,
    edge_numbers: Vec<f64>,
    /// How far edges can be from the faces beside them.
    loose: f64,
}

impl<'a> Outline<'a> {
    fn corner(&mut self, places: &Places<'a>, id: &VertexId) -> Option<(usize, Point3)> {
        let (&name, &p) = places.points.get_key_value(id.as_str())?;
        let list = &mut self.corner_list;
        let k = *self.corners.entry(name).or_insert_with(|| {
            list.push(p);
            list.len() - 1
        });
        Some((k, p))
    }

    fn edge(&mut self, places: &Places<'a>, id: &EdgeId) -> Option<usize> {
        if let Some(&k) = self.edges.get(id) {
            return Some(k);
        }
        let edge = *places.edges.get(id)?;
        let geometry = edge.carrier.curve().and_then(|id| places.curve(id));
        let (a, b) = match &edge.ends {
            Some(ends) => (self.corner(places, &ends.start)?, self.corner(places, &ends.end)?),
            // One that closes with no corner on it: a round one starts at its x.
            None => {
                let (centre, major, _) = round(geometry?)?;
                let p = Point3::new(centre.x + major.x, centre.y + major.y, centre.z + major.z);
                self.corner_list.push(p);
                let corner = (self.corner_list.len() - 1, p);
                (corner, corner)
            }
        };
        let (from, to) = run(edge, geometry, Some((a.1, b.1)));
        self.edge_numbers.extend([a.0 as f64, b.0 as f64, from, to]);
        curve(&mut self.edge_numbers, geometry, false);
        if let Some(off) = edge.tolerance {
            self.loose = self.loose.max(off.get());
        }
        self.edges.insert(&edge.id, self.edge_count);
        self.edge_count += 1;
        Some(self.edge_count - 1)
    }

    /// An edge that is only a point, which is what a loop of one corner is there.
    fn point(&mut self, places: &Places<'a>, id: &VertexId) -> Option<usize> {
        let (k, _) = self.corner(places, id)?;
        self.edge_numbers.extend([k as f64, k as f64, 0.0, 0.0, 1.0, 0.0]);
        self.edge_count += 1;
        Some(self.edge_count - 1)
    }
}

/// The numbers of a body's shape, or none where it is no solid or sheet.
pub fn numbers(ir: &CadIr, places: &Places, body: &BodyId) -> Option<Vec<f64>> {
    let mut outline = Outline::default();
    let mut shells: Vec<f64> = Vec::new();
    let mut shell_count = 0.0;
    for (lump, region) in places.regions.get(body)?.iter().enumerate() {
        for shell in region.stated_shells() {
            let Some(faces) = places.faces.get(shell.as_str()) else { continue };
            shell_count += 1.0;
            shells.extend([lump as f64, faces.len() as f64]);
            for face in faces {
                let at = shells.len();
                shells.push(0.0);
                let other = surface(&mut shells, places, &face.surface, 0);
                shells[at] = f64::from(u8::from((face.sense == Sense::Reversed) != other));
                shells.push(face.loops.stated().count() as f64);
                for id in face.loops.stated() {
                    match &places.loops.get(id.as_str())?.boundary {
                        LoopBoundary::Vertex { vertex, .. } => shells.extend([1.0, outline.point(places, vertex)? as f64, 0.0]),
                        LoopBoundary::Ring(ring) => {
                            shells.push(ring.coedges().len() as f64);
                            for id in ring.coedges() {
                                let coedge = places.coedges.get(id.as_str())?;
                                shells.extend([outline.edge(places, &coedge.edge)? as f64, f64::from(u8::from(coedge.sense == Sense::Reversed))]);
                            }
                        }
                    }
                }
            }
        }
    }
    if shell_count == 0.0 {
        return None;
    }
    // Moved to where the body is, and into centimetres.
    let mut out = vec![1.0];
    match ir.geometry.bodies.iter().find(|one| &one.id == body)?.transform {
        Some(place) if place.is_proper_rigid() => {
            let rows = place.affine_rows();
            for column in 0..3 {
                out.extend(rows.iter().map(|row| row[column]));
            }
            out.extend(rows.iter().map(|row| row[3] * CM));
        }
        Some(_) => return None,
        None => out.extend([1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0]),
    }
    out.push(CM);
    out.push(outline.corner_list.len() as f64);
    for p in outline.corner_list {
        point(&mut out, p);
    }
    out.push(outline.edge_count as f64);
    out.extend(outline.edge_numbers);
    out.push(shell_count);
    out.extend(shells);
    out.push(outline.loose);
    Some(out)
}
