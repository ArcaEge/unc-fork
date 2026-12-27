//! Bodies as unc works them out (src/export/solids.js), made into a document
//! that cadmpeg's writers take. Lengths are millimetres here.

use cadmpeg_ir::geometry::analytic::{
    CircleCurve, ConeSurface, CylinderSurface, EllipseCurve, LineCurve, PlaneSurface, SphereSurface, TorusSurface,
};
use cadmpeg_ir::geometry::nurbs::{NurbsCurve, NurbsPoleGrid, NurbsPoles3, NurbsSurface, NurbsSurfaceAxis, WeightedPole3};
use cadmpeg_ir::geometry::procedural_surfaces::ProceduralSurfaceDefinition;
use cadmpeg_ir::geometry::surface_payloads::{ExtrusionSurfaceConstruction, OffsetSurfaceConstruction, RevolutionSurfaceConstruction};
use cadmpeg_ir::geometry::{Curve, CurveGeometry, ProceduralSurface, SolvedCurveGeometry, SolvedSurfaceGeometry, Surface, SurfaceGeometry};
use cadmpeg_ir::ids::{
    BodyId, CoedgeId, CurveId, EdgeId, FaceId, LoopId, OccurrenceId, PointId, ProceduralSurfaceId, ProductDefinitionId, RegionId, ShellId, SurfaceId,
    VertexId,
};
use cadmpeg_ir::math::{Point3, Vector3};
use cadmpeg_ir::products::{ExternalDocument, Occurrence, ProductDefinition, ProductDefinitionKind, Storage};
use cadmpeg_ir::scalar::{FiniteReal, NonZeroReal, PositiveLength};
use cadmpeg_ir::topology::{
    radial_rings, Body, BodyKind, Coedge, Color, Edge, EdgeCarrier, EdgeEnds, Face, FaceLoops, Loop, LoopBoundary, LoopRing, Point, Region, Sense,
    Shell, Vertex,
};
use cadmpeg_ir::transform::Transform;
use cadmpeg_ir::units::{FinitePoint3, UnitVector3};
use cadmpeg_ir::up_axis::UpAxis;
use cadmpeg_ir::CadIr;

/// What the page says about the design beside its numbers.
#[derive(serde::Deserialize)]
pub struct About {
    pub name: String,
    pub parts: Vec<AboutPart>,
    /// Where each part is, once or more each.
    pub uses: Vec<Use>,
    /// Which way is up in it: y or z.
    pub up: Option<String>,
}
#[derive(serde::Deserialize)]
pub struct AboutPart {
    pub name: String,
    pub bodies: Vec<AboutBody>,
}
#[derive(serde::Deserialize)]
pub struct AboutBody {
    pub name: String,
    /// Red, green, blue and how solid it looks, 0 to 1.
    pub color: Option<[f64; 4]>,
}
#[derive(serde::Deserialize)]
pub struct Use {
    pub part: usize,
    pub name: String,
    /// Three rows of four, or none where it is as its numbers say.
    pub place: Option<[[f64; 4]; 3]>,
}

type Made<T> = Result<T, String>;

macro_rules! id {
    ($type:ident, $kind:literal, $key:expr) => {
        $type::compose(&cadmpeg_ir::identity_namespace!("unc", "design", $kind), $key)
    };
}

/// How closely edges and faces meet where a body doesn't say, in millimetres.
const NEAR: f64 = 0.001;

struct Reader<'a> {
    numbers: &'a [f64],
    at: usize,
    /// How closely things meet in the body where they do least.
    near: f64,
    ir: CadIr,
    /// How many of each kind of thing there are so far.
    points: usize,
    curves: usize,
    edges: usize,
    surfaces: usize,
    shells: usize,
    regions: usize,
    faces: usize,
    loops: usize,
    coedges: usize,
}

/// The numbers of the first things of each body, by which one that a writer
/// speaks of is found again.
#[derive(Default)]
pub struct Starts(Vec<[(&'static str, usize); 9]>);

impl Starts {
    /// The body that a message names something of.
    pub fn body_in(&self, message: &str) -> Option<usize> {
        let (kind, rest) = message.split_once("unc:design:")?.1.split_once('#')?;
        let digits = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
        let k: usize = rest[..digits].parse().ok()?;
        if kind == "body" {
            return Some(k);
        }
        let kind = if kind == "vertex" { "point" } else { kind };
        self.0.iter().rposition(|starts| starts.iter().any(|(name, first)| *name == kind && *first <= k))
    }
}

pub fn document(about: &About, numbers: &[f64]) -> Made<(CadIr, Starts)> {
    let mut reader = Reader {
        numbers,
        at: 0,
        near: NEAR,
        ir: CadIr::empty(),
        points: 0,
        curves: 0,
        edges: 0,
        surfaces: 0,
        shells: 0,
        regions: 0,
        faces: 0,
        loops: 0,
        coedges: 0,
    };
    let mut bodies = 0usize;
    let mut starts = Starts::default();
    let mut parts = Vec::new();
    for part in &about.parts {
        let mut own = Vec::new();
        for body in &part.bodies {
            let id = id!(BodyId, "body", bodies);
            bodies += 1;
            starts.0.push([
                ("point", reader.points),
                ("curve", reader.curves),
                ("edge", reader.edges),
                ("surface", reader.surfaces),
                ("shell", reader.shells),
                ("region", reader.regions),
                ("face", reader.faces),
                ("loop", reader.loops),
                ("coedge", reader.coedges),
            ]);
            reader.body(&id, body)?;
            own.push(id);
        }
        parts.push(own);
    }
    let near = reader.near;
    let mut ir = reader.ir;
    // (Programs mend a shape as finely as its file says it is exact, and take
    // minutes over one that says it is a thousand times what it is.)
    if let Some(near) = PositiveLength::new(near) {
        ir.tolerances.linear = near;
    }
    radial_rings::link(&mut ir.geometry.coedges);
    ir.up_axis = match about.up.as_deref() {
        Some("y") => Some(UpAxis::Y),
        Some("z") => Some(UpAxis::Z),
        _ => None,
    };

    let mut root = ProductDefinition::root(id!(ProductDefinitionId, "product", 0usize), ExternalDocument::default());
    match &about.uses[..] {
        // One part by itself is the design.
        [one] if one.place.is_none() => {
            root.source_name = Some(about.parts[one.part].name.clone());
            root.kind = Some(ProductDefinitionKind::Part);
            root.bodies = std::mem::take(&mut parts[one.part]);
        }
        uses => {
            root.source_name = Some(about.name.clone());
            root.kind = Some(ProductDefinitionKind::Assembly);
            for (k, part) in about.parts.iter().enumerate() {
                let mut made = ProductDefinition::new(id!(ProductDefinitionId, "product", k + 1), Storage::Embedded);
                made.source_name = Some(part.name.clone());
                made.kind = Some(ProductDefinitionKind::Part);
                made.bodies = std::mem::take(&mut parts[k]);
                ir.model.product_definitions.push(made);
            }
            for (k, one) in uses.iter().enumerate() {
                let place = one.place.map(|rows| Transform::affine(rows).ok_or("a part is nowhere")).transpose()?;
                let mut made = Occurrence::new(id!(OccurrenceId, "occurrence", k), id!(ProductDefinitionId, "product", one.part + 1), place);
                made.name = Some(one.name.clone());
                root.occurrences.push(made.id.clone());
                ir.model.occurrences.push(made);
            }
        }
    }
    ir.model.product_definitions.push(root);
    ir.finalize();
    Ok((ir, starts))
}

impl Reader<'_> {
    fn take(&mut self, n: usize) -> Made<&[f64]> {
        let list = self.numbers.get(self.at..self.at + n).ok_or("the numbers stop short")?;
        self.at += n;
        Ok(list)
    }
    fn next(&mut self) -> Made<f64> {
        Ok(self.take(1)?[0])
    }
    fn count(&mut self) -> Made<usize> {
        let n = self.next()?;
        // (No list is longer than the numbers there are.)
        if n < 0.0 || n > self.numbers.len() as f64 {
            return Err("a count that can't be".into());
        }
        Ok(n as usize)
    }
    fn point(&mut self) -> Made<Point3> {
        let p = self.take(3)?;
        Ok(Point3::new(p[0], p[1], p[2]))
    }
    fn vector(&mut self) -> Made<Vector3> {
        let p = self.take(3)?;
        Ok(Vector3::new(p[0], p[1], p[2]))
    }
    fn poles(&mut self, n: usize) -> Made<Vec<(Point3, f64)>> {
        (0..n).map(|_| Ok((self.point()?, self.next()?))).collect()
    }

    fn body(&mut self, id: &BodyId, about: &AboutBody) -> Made<()> {
        let near = self.next()?;
        self.near = self.near.max(near);
        let loose = if near > NEAR * 1.000_001 { PositiveLength::new(near) } else { None };
        let first_point = self.points;
        let n = self.count()?;
        for _ in 0..n {
            let at = FinitePoint3::new(self.point()?).ok_or("a corner is nowhere")?;
            let k = self.points;
            self.points += 1;
            self.ir.geometry.points.push(Point::new(id!(PointId, "point", k), at, None));
            self.ir.geometry.vertices.push(Vertex { id: id!(VertexId, "vertex", k), point: id!(PointId, "point", k), tolerance: loose });
        }
        let first_edge = self.edges;
        let edges = self.count()?;
        for _ in 0..edges {
            let (a, b) = (self.count()?, self.count()?);
            if a >= n || b >= n {
                return Err("an edge of no corner".into());
            }
            let range = [self.next()?, self.next()?];
            let curve = self.curve()?;
            let k = self.edges;
            self.edges += 1;
            self.ir.geometry.edges.push(Edge {
                id: id!(EdgeId, "edge", k),
                carrier: EdgeCarrier::new(Some(curve), Some(range))?,
                ends: Some(EdgeEnds::new(id!(VertexId, "vertex", first_point + a), id!(VertexId, "vertex", first_point + b))),
                tolerance: loose,
            });
        }

        // A solid's shells, the outer one first, are a region of it.
        let shells = self.count()?;
        let mut lumps: Vec<(usize, Vec<ShellId>, Vec<ShellId>)> = Vec::new();
        for _ in 0..shells {
            let lump = self.count()?;
            let closed = self.next()? != 0.0;
            let place = lumps.iter().position(|one| one.0 == lump).unwrap_or_else(|| {
                lumps.push((lump, Vec::new(), Vec::new()));
                lumps.len() - 1
            });
            let shell = id!(ShellId, "shell", self.shells);
            self.shells += 1;
            let faces = self.count()?;
            for _ in 0..faces {
                self.face(&shell, (first_point, n), (first_edge, edges), loose)?;
            }
            if closed { &mut lumps[place].1 } else { &mut lumps[place].2 }.push(shell);
        }
        let (mut solid, mut sheet) = (false, false);
        for (_, closed, open) in lumps {
            solid |= !closed.is_empty();
            sheet |= !open.is_empty();
            let regions = std::iter::once(closed).filter(|shells| !shells.is_empty()).chain(open.into_iter().map(|shell| vec![shell]));
            for shells in regions {
                let region = id!(RegionId, "region", self.regions);
                self.regions += 1;
                for shell in &shells {
                    self.ir.geometry.shells.push(Shell::new(shell.clone(), region.clone()));
                }
                self.ir.geometry.regions.push(Region::new(region, id.clone(), shells));
            }
        }
        self.ir.geometry.bodies.push(Body {
            id: id.clone(),
            kind: match (solid, sheet) {
                (true, false) => BodyKind::Solid,
                (false, _) => BodyKind::Sheet,
                (true, true) => BodyKind::General,
            },
            transform: None,
            name: Some(about.name.clone()),
            color: about.color.and_then(|[r, g, b, a]| Color::new(r, g, b, a)),
            visible: None,
            unstated: None,
        });
        Ok(())
    }

    fn face(&mut self, shell: &ShellId, (first_point, points): (usize, usize), (first_edge, edges): (usize, usize), loose: Option<PositiveLength>) -> Made<()> {
        let face = id!(FaceId, "face", self.faces);
        self.faces += 1;
        let against = self.next()? != 0.0;
        let surface = self.surface()?;
        let count = self.count()?;
        let mut loops = Vec::with_capacity(count);
        for _ in 0..count {
            let ring = id!(LoopId, "loop", self.loops);
            self.loops += 1;
            let length = self.count()?;
            let boundary = if length == 0 {
                let vertex = self.count()?;
                if vertex >= points {
                    return Err("a loop of no corner".into());
                }
                LoopBoundary::Vertex { vertex: id!(VertexId, "vertex", first_point + vertex), pcurves: Vec::new() }
            } else {
                let mut coedges = Vec::with_capacity(length);
                for _ in 0..length {
                    let edge = self.count()?;
                    let backwards = self.next()? != 0.0;
                    if edge >= edges {
                        return Err("a loop of no edge".into());
                    }
                    let coedge = id!(CoedgeId, "coedge", self.coedges);
                    self.coedges += 1;
                    self.ir.geometry.coedges.push(Coedge {
                        id: coedge.clone(),
                        owner_loop: ring.clone(),
                        edge: id!(EdgeId, "edge", first_edge + edge),
                        radial_next: coedge.clone(),
                        sense: if backwards { Sense::Reversed } else { Sense::Forward },
                        pcurves: Vec::new(),
                        use_curve: None,
                    });
                    coedges.push(coedge);
                }
                LoopBoundary::Ring(LoopRing::new(coedges, Vec::new()).map_err(|error| error.to_string())?)
            };
            self.ir.geometry.loops.push(Loop { id: ring.clone(), face: face.clone(), boundary });
            loops.push(ring);
        }
        self.ir.geometry.faces.push(Face {
            id: face,
            shell: shell.clone(),
            surface,
            sense: if against { Sense::Reversed } else { Sense::Forward },
            loops: FaceLoops::unspecified(loops),
            name: None,
            color: None,
            tolerance: loose,
        });
        Ok(())
    }

    fn curve(&mut self) -> Made<CurveId> {
        let geometry = match self.count()? {
            1 => SolvedCurveGeometry::Line(LineCurve::try_new(self.point()?, self.vector()?)?),
            2 => {
                let (centre, axis, x) = (self.point()?, self.vector()?, self.vector()?);
                let (r, s) = (self.next()?, self.next()?);
                if r == s {
                    SolvedCurveGeometry::Circle(CircleCurve::try_new(centre, axis, x, r)?)
                } else {
                    SolvedCurveGeometry::Ellipse(EllipseCurve::try_new(centre, axis, x, r, s)?)
                }
            }
            3 => {
                let degree = self.count()? as u32;
                let knots = self.count()?;
                let knots = self.take(knots)?.to_vec();
                let n = self.count()?;
                let poles = self.poles(n)?;
                let poles = if even(poles.iter()) {
                    NurbsPoles3::Polynomial { points: poles.into_iter().map(|(p, _)| p).collect() }
                } else {
                    NurbsPoles3::Rational { points: weighted(poles)? }
                };
                SolvedCurveGeometry::Nurbs(NurbsCurve::new(degree, knots, poles, false).map_err(|error| error.to_string())?)
            }
            _ => return Err("a curve of no kind".into()),
        };
        let id = id!(CurveId, "curve", self.curves);
        self.curves += 1;
        self.ir.geometry.curves.push(Curve { id: id.clone(), geometry: CurveGeometry::Solved(geometry), parameter_range: None, source_object: None });
        Ok(id)
    }

    fn surface(&mut self) -> Made<SurfaceId> {
        let id = id!(SurfaceId, "surface", self.surfaces);
        let construction = id!(ProceduralSurfaceId, "construction", self.surfaces);
        self.surfaces += 1;
        let kind = self.count()?;
        let solved = match kind {
            1 => SolvedSurfaceGeometry::Plane(PlaneSurface::try_new(self.point()?, self.vector()?, self.vector()?)?),
            2 => SolvedSurfaceGeometry::Cylinder(CylinderSurface::try_new(self.point()?, self.vector()?, self.vector()?, self.next()?)?),
            3 => SolvedSurfaceGeometry::Cone(ConeSurface::try_new(self.point()?, self.vector()?, self.vector()?, self.next()?, 1.0, self.next()?)?),
            4 => SolvedSurfaceGeometry::Sphere(SphereSurface::try_new(self.point()?, self.vector()?, self.vector()?, self.next()?)?),
            5 => SolvedSurfaceGeometry::Torus(TorusSurface::try_new(self.point()?, self.vector()?, self.vector()?, self.next()?, self.next()?)?),
            6 => {
                let degrees = [self.count()? as u32, self.count()? as u32];
                let n = self.count()?;
                let us = self.take(n)?.to_vec();
                let n = self.count()?;
                let vs = self.take(n)?.to_vec();
                let (columns, rows) = (self.count()?, self.count()?);
                let grid = (0..columns).map(|_| self.poles(rows)).collect::<Made<Vec<_>>>()?;
                let grid = if even(grid.iter().flatten()) {
                    NurbsPoleGrid::Polynomial { rows: grid.into_iter().map(|row| row.into_iter().map(|(p, _)| p).collect()).collect() }
                } else {
                    NurbsPoleGrid::Rational { rows: grid.into_iter().map(weighted).collect::<Made<Vec<_>>>()? }
                };
                let axis = |degree, knots| NurbsSurfaceAxis::new(degree, knots, false);
                let made = NurbsSurface::new(axis(degrees[0], us), axis(degrees[1], vs), grid, false).map_err(|error| error.to_string())?;
                SolvedSurfaceGeometry::Nurbs(made)
            }
            7..=9 => {
                let definition = match kind {
                    7 => {
                        let curve = self.curve()?;
                        let along = self.vector()?;
                        ProceduralSurfaceDefinition::Extrusion(ExtrusionSurfaceConstruction::try_new(curve, None, along, None, None).map_err(|error| error.to_string())?)
                    }
                    8 => {
                        let curve = self.curve()?;
                        let origin = FinitePoint3::new(self.point()?).ok_or("an axis is nowhere")?;
                        let axis = UnitVector3::new(self.vector()?).ok_or("an axis with no direction")?;
                        let turn = [0.0, std::f64::consts::TAU];
                        ProceduralSurfaceDefinition::Revolution(
                            RevolutionSurfaceConstruction::try_new(curve, (origin, axis), turn, None, None, true, None).map_err(|error| error.to_string())?,
                        )
                    }
                    _ => {
                        let distance = FiniteReal::new(self.next()?).ok_or("an offset of nothing")?;
                        ProceduralSurfaceDefinition::Offset(OffsetSurfaceConstruction::neutral(self.surface()?, distance))
                    }
                };
                self.ir.geometry.surfaces.push(Surface {
                    id: id.clone(),
                    geometry: SurfaceGeometry::Procedural { construction: construction.clone(), cache: None },
                    source_object: None,
                });
                self.ir.geometry.procedural_surfaces.push(ProceduralSurface::new(construction, definition, None));
                return Ok(id);
            }
            _ => return Err("a surface of no kind".into()),
        };
        self.ir.geometry.surfaces.push(Surface { id: id.clone(), geometry: SurfaceGeometry::Solved(solved), source_object: None });
        Ok(id)
    }
}

fn even<'a>(mut poles: impl Iterator<Item = &'a (Point3, f64)>) -> bool {
    let first = poles.next().map_or(1.0, |pole| pole.1);
    poles.all(|pole| (pole.1 - first).abs() < 1e-12)
}

fn weighted(poles: Vec<(Point3, f64)>) -> Made<Vec<WeightedPole3<Point3>>> {
    poles.into_iter().map(|(point, weight)| Ok(WeightedPole3 { point, weight: NonZeroReal::new(weight).ok_or("a spline's point with no weight")? })).collect()
}
