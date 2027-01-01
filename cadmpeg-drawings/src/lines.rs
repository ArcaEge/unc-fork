//! What a drawing has to draw, with each block where it is put: its lines,
//! layer by layer, and where its solids and meshes go.

use std::collections::{HashMap, HashSet};
use std::hash::Hash;

use cadmpeg_ir::display::DisplayIndex;
use cadmpeg_ir::eval::admission::EvaluationAdmission;
use cadmpeg_ir::eval::model_curve_point_by_id;
use cadmpeg_ir::geometry::SolvedCurveGeometry;
use cadmpeg_ir::ids::{BodyId, EdgeId, LayerId, OccurrenceId, ProductDefinitionId};
use cadmpeg_ir::index::ModelIndex;
use cadmpeg_ir::math::Point3;
use cadmpeg_ir::presentation::{hidden_layers, PresentationItem};
use cadmpeg_ir::products::{Occurrence, ProductDefinition};
use cadmpeg_ir::tessellation::{Meshed, Tessellation};
use cadmpeg_ir::topology::{Color, Shell};
use cadmpeg_ir::CadIr;

use crate::shape::{run, Places};

/// Millimetres to centimetres.
const CM: f64 = 0.1;
/// More lines than a page can draw, and more blocks than one should have.
const MOST: usize = 2_000_000;
const PLACED: usize = 100_000;
const DEEPEST: usize = 16;
/// How far round a curve each of its pieces goes.
const STEP: f64 = std::f64::consts::PI / 32.0;

type Rows = [[f64; 4]; 3];
const STILL: Rows = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]];

pub struct Layer {
    pub name: String,
    pub hidden: bool,
    /// Six numbers a line, in centimetres.
    pub lines: Vec<f32>,
    /// Which of those each outline starts at.
    pub starts: Vec<u32>,
    /// How many lines there are of each colour.
    colors: HashMap<[u8; 3], usize>,
}

impl Layer {
    /// The colour that most of it has. (What is drawn can have its own, but
    /// seldom does.)
    pub fn color(&self) -> Option<[u8; 3]> {
        self.colors.iter().max_by_key(|(color, count)| (**count, **color)).map(|(color, _)| *color)
    }
}

/// A solid or a mesh, by its number in the model, and where it goes.
pub struct Placed {
    pub body: usize,
    pub layer: usize,
    pub matrix: [f64; 16],
}

pub struct Drawing {
    pub layers: Vec<Layer>,
    pub placed: Vec<Placed>,
    /// How many texts and dimensions it has, which aren't drawn.
    pub texts: usize,
    /// Whether there was more than could be drawn.
    pub more: bool,
}

struct Walk<'a> {
    ir: &'a CadIr,
    index: ModelIndex<'a>,
    places: Places<'a>,
    display: DisplayIndex<'a>,
    shells: HashMap<&'a str, &'a Shell>,
    definitions: HashMap<&'a ProductDefinitionId, &'a ProductDefinition>,
    occurrences: HashMap<&'a OccurrenceId, &'a Occurrence>,
    bodies: HashMap<&'a BodyId, usize>,
    meshes: HashMap<&'a ProductDefinitionId, Vec<(usize, &'a Tessellation)>>,
    layer_of: Layers<'a>,
    /// The points along each body's lines, as they are in its block.
    known: HashMap<&'a BodyId, Vec<Vec<Point3>>>,
    inside: HashSet<&'a ProductDefinitionId>,
    blocks: usize,
    count: usize,
    out: Drawing,
}

#[derive(Default)]
struct Layers<'a> {
    bodies: HashMap<&'a str, usize>,
    meshes: HashMap<&'a str, usize>,
    blocks: HashMap<&'a str, usize>,
    /// The one that what is in a block has of wherever that is put.
    plain: Option<usize>,
}

pub fn of(ir: &CadIr) -> Drawing {
    let hidden: HashSet<&LayerId> = hidden_layers(&ir.model.presentation_layers);
    let mut layers = Vec::new();
    let mut layer_of = Layers::default();
    for (k, layer) in ir.model.presentation_layers.iter().enumerate() {
        layers.push(Layer { name: layer.name.clone(), hidden: hidden.contains(&layer.id), lines: Vec::new(), starts: Vec::new(), colors: HashMap::new() });
        if layer.name == "0" {
            layer_of.plain = Some(k);
        }
        for item in &layer.items {
            match &item.entity {
                PresentationItem::Body { body } => layer_of.bodies.insert(body.as_str(), k),
                PresentationItem::Tessellation { tessellation } => layer_of.meshes.insert(tessellation.as_str(), k),
                PresentationItem::Occurrence { occurrence } => layer_of.blocks.insert(occurrence.as_str(), k),
                _ => None,
            };
        }
    }
    // (What is on none has one of its own, which has no name.)
    layers.push(Layer { name: String::new(), hidden: false, lines: Vec::new(), starts: Vec::new(), colors: HashMap::new() });
    let mut meshes: HashMap<_, Vec<_>> = HashMap::new();
    // (As `Model::new` numbers them: the bodies, and then the meshes that are no
    // body's.)
    let mut number = ir.geometry.bodies.len();
    for mesh in &ir.model.tessellations {
        if let Meshed::Definition { definition, .. } = &mesh.of {
            meshes.entry(definition).or_default().push((number, mesh));
            number += 1;
        }
    }
    let mut walk = Walk {
        ir,
        index: ModelIndex::new_model_only(ir),
        places: Places::of(ir),
        display: DisplayIndex::of(ir),
        shells: ir.geometry.shells.iter().map(|one| (one.id.as_str(), one)).collect(),
        definitions: by(&ir.model.product_definitions, |one| &one.id),
        occurrences: by(&ir.model.occurrences, |one| &one.id),
        bodies: ir.geometry.bodies.iter().enumerate().map(|(k, one)| (&one.id, k)).collect(),
        meshes,
        layer_of,
        known: HashMap::new(),
        inside: HashSet::new(),
        blocks: 0,
        count: 0,
        out: Drawing { layers, placed: Vec::new(), texts: texts(ir), more: false },
    };
    let root = ir.model.product_definitions.iter().find(|one| one.is_root());
    if let Some(root) = root {
        walk.block(root, STILL, None, 0);
    }
    // A drawing laid out on its sheets alone has nothing else to show. (Only the
    // first that has something: they would all be on top of each other.)
    if walk.nothing() {
        let put: HashSet<_> = ir.model.occurrences.iter().map(|one| &one.prototype).collect();
        for sheet in &ir.model.product_definitions {
            if !sheet.is_root() && !put.contains(&sheet.id) && sheet.id.as_str().starts_with("dwg:layout:") && walk.nothing() {
                walk.block(sheet, STILL, None, 0);
            }
        }
    }
    walk.out
}

fn by<'a, K: Eq + Hash, T>(list: &'a [T], id: impl Fn(&'a T) -> &'a K) -> HashMap<&'a K, &'a T> {
    list.iter().map(|one| (id(one), one)).collect()
}

/// (A dimension is there twice: what it says, and how it looks.)
fn texts(ir: &CadIr) -> usize {
    use cadmpeg_ir::pmi::PmiDefinition;
    ir.model.pmi.iter().filter(|one| matches!(one.definition, PmiDefinition::Presentation { .. })).count()
}

impl<'a> Walk<'a> {
    fn nothing(&self) -> bool {
        self.out.placed.is_empty() && self.count == 0
    }

    /// Draws a block, with `above` the layer that it is put on.
    fn block(&mut self, block: &'a ProductDefinition, at: Rows, above: Option<usize>, deep: usize) {
        if deep > DEEPEST || !self.inside.insert(&block.id) {
            return;
        }
        for id in block.listed_bodies() {
            let Some((id, k)) = self.bodies.get_key_value(id).map(|(id, k)| (*id, *k)) else { continue };
            if !self.display.is_shown(id) {
                continue;
            }
            let layer = self.layer(self.layer_of.bodies.get(id.as_str()).copied(), above);
            let at = self.ir.geometry.bodies[k].transform.map_or(at, |own| times(&at, own.affine_rows()));
            if self.places.faces_of(id).next().is_some() {
                self.put(k, layer, at);
                continue;
            }
            if !self.known.contains_key(id) {
                let lines = self.lines(id);
                self.known.insert(id, lines);
            }
            let color = self.display.color(id);
            let lines = &self.known[id];
            for line in lines {
                outline(&mut self.out, &mut self.count, layer, line, &at, color);
            }
        }
        for (k, mesh) in self.meshes.get(&block.id).cloned().unwrap_or_default() {
            let Meshed::Definition { name, color, visible, .. } = &mesh.of else { continue };
            if *visible == Some(false) || !self.display.is_shown(&mesh.id) {
                continue;
            }
            let layer = self.layer(self.layer_of.meshes.get(mesh.id.as_str()).copied(), above);
            // A filled corner of a drawing, and not a side of something.
            if matches!(name.as_ref().map(ToString::to_string).as_deref(), Some("solid" | "trace")) {
                let color = color.or_else(|| self.display.color(&mesh.id));
                for line in rim(mesh) {
                    outline(&mut self.out, &mut self.count, layer, &line, &at, color);
                }
            } else {
                self.put(k, layer, at);
            }
        }
        for id in &block.occurrences {
            let Some(one) = self.occurrences.get(id).copied() else { continue };
            if one.suppressed == Some(true) || one.visible == Some(false) || !self.display.is_shown(&one.id) {
                continue;
            }
            self.blocks += 1;
            if self.blocks > PLACED || self.count > MOST {
                self.out.more = true;
                break;
            }
            let Some(of) = self.definitions.get(&one.prototype).copied() else { continue };
            let at = one.transform.map_or(at, |own| times(&at, own.affine_rows()));
            let layer = self.layer(self.layer_of.blocks.get(one.id.as_str()).copied(), above);
            self.block(of, at, Some(layer), deep + 1);
        }
        self.inside.remove(&block.id);
    }

    fn layer(&self, own: Option<usize>, above: Option<usize>) -> usize {
        match (own, above) {
            (own, Some(above)) if own == self.layer_of.plain || own.is_none() => above,
            (own, _) => own.unwrap_or(self.out.layers.len() - 1),
        }
    }

    fn put(&mut self, body: usize, layer: usize, at: Rows) {
        let mut matrix = [0.0; 16];
        for (r, row) in at.iter().enumerate() {
            for (c, value) in row.iter().enumerate() {
                matrix[c * 4 + r] = if c == 3 { value * CM } else { *value };
            }
        }
        matrix[15] = 1.0;
        self.out.placed.push(Placed { body, layer, matrix });
    }

    /// Points along each of a body's lines. Edges that go on from each other are
    /// one line, as a polyline is.
    fn lines(&self, body: &BodyId) -> Vec<Vec<Point3>> {
        let mut out: Vec<Vec<Point3>> = Vec::new();
        for shell in self.places.regions.get(body).into_iter().flatten().flat_map(|region| region.stated_shells()).filter_map(|id| self.shells.get(id.as_str())) {
            for edge in shell.wire_edges() {
                let points = self.points(edge);
                if points.len() < 2 {
                    continue;
                }
                match out.last_mut() {
                    Some(line) if line.last().is_some_and(|last| last.distance(points[0]) < 1e-9) => line.extend_from_slice(&points[1..]),
                    _ => out.push(points),
                }
            }
        }
        out
    }

    fn points(&self, edge: &EdgeId) -> Vec<Point3> {
        let places = &self.places;
        let Some(edge) = places.edges.get(edge) else { return vec![] };
        let ends = edge.ends.as_ref().and_then(|ends| Some((*places.points.get(ends.start.as_str())?, *places.points.get(ends.end.as_str())?)));
        let Some(curve) = edge.carrier.curve() else { return vec![] };
        let geometry = places.curve(curve);
        if let (Some(SolvedCurveGeometry::Line(_)), Some((a, b))) = (geometry, ends) {
            return vec![a, b];
        }
        let (from, to) = run(edge, geometry, ends);
        if !(to - from).is_finite() {
            return vec![];
        }
        let steps = match geometry {
            Some(SolvedCurveGeometry::Nurbs(spline)) => (spline.pole_count() * 8).clamp(16, 400),
            Some(SolvedCurveGeometry::Circle(_) | SolvedCurveGeometry::Ellipse(_)) => ((((to - from).abs() / STEP).ceil()) as usize).clamp(2, 128),
            _ => 64,
        };
        (0..=steps).filter_map(|k| model_curve_point_by_id(EvaluationAdmission::Standard, &self.index, curve, from + (to - from) * k as f64 / steps as f64).ok().map(|p| p.get())).collect()
    }
}

fn outline(out: &mut Drawing, count: &mut usize, layer: usize, points: &[Point3], at: &Rows, color: Option<Color>) {
    if *count > MOST {
        out.more = true;
        return;
    }
    let layer = &mut out.layers[layer];
    layer.starts.push((layer.lines.len() / 6) as u32);
    let placed = |p: &Point3| at.map(|row| ((row[0] * p.x + row[1] * p.y + row[2] * p.z + row[3]) * CM) as f32);
    let mut before = placed(&points[0]);
    for point in &points[1..] {
        let next = placed(point);
        layer.lines.extend(before);
        layer.lines.extend(next);
        before = next;
    }
    *count += points.len() - 1;
    if let Some(color) = color {
        *layer.colors.entry([color.r(), color.g(), color.b()].map(|one| (one * 255.0).round() as u8)).or_default() += points.len() - 1;
    }
}

/// The sides of a mesh that only one of its triangles has, each as a line.
fn rim(mesh: &Tessellation) -> Vec<Vec<Point3>> {
    let points: Vec<Point3> = mesh.vertices().into_iter().map(|p| p.get()).collect();
    let mut sides: HashMap<(u32, u32), usize> = HashMap::new();
    let all: Vec<(u32, u32)> = mesh.triangles().iter().flat_map(|[a, b, c]| [(*a, *b), (*b, *c), (*c, *a)]).collect();
    for (a, b) in &all {
        *sides.entry((*a.min(b), *a.max(b))).or_default() += 1;
    }
    all.into_iter().filter(|(a, b)| sides[&(*a.min(b), *a.max(b))] == 1).filter_map(|(a, b)| Some(vec![*points.get(a as usize)?, *points.get(b as usize)?])).collect()
}

fn times(a: &Rows, b: [[f64; 4]; 3]) -> Rows {
    let mut out = [[0.0; 4]; 3];
    for (r, row) in out.iter_mut().enumerate() {
        for (c, value) in row.iter_mut().enumerate() {
            *value = (0..3).map(|k| a[r][k] * b[k][c]).sum::<f64>() + if c == 3 { a[r][3] } else { 0.0 };
        }
    }
    out
}
