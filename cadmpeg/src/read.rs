//! What a file that cadmpeg read has to draw: its parts and where they are, as
//! JSON, and its bodies' meshes one at a time.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::sync::Arc;

use cadmpeg_core::decode::{Companion, CompanionError, Companions, DecodeArena, DecodeContext, DecodeDemand, DecodeDepth, DecodePolicy, View};
use cadmpeg_ir::assets::AssetContent;
use cadmpeg_ir::codec::{ContentDigest, DecodeFailure};
use cadmpeg_ir::display::DisplayIndex;
use cadmpeg_ir::eval::admission::EvaluationAdmission;
use cadmpeg_ir::eval::model_curve_point_by_id;
use cadmpeg_ir::geometry::{SolvedCurveGeometry, SolvedSurfaceGeometry, SurfaceGeometry};
use cadmpeg_ir::ids::{BodyId, CurveId, OccurrenceId, ProductDefinitionId};
use cadmpeg_ir::index::ModelIndex;
use cadmpeg_ir::math::{Point3, Vector3};
use cadmpeg_ir::products::Storage;
use cadmpeg_ir::report::Severity;
use cadmpeg_ir::tessellation::{ColorAddressing, Meshed, Tessellation};
use cadmpeg_ir::topology::{Body, Color, Face};
use cadmpeg_ir::transform::Transform;
use cadmpeg_ir::CadIr;
use cadmpeg_tessellate::{Options, Tessellator};
use serde_json::{json, Value};

use crate::shape::Places;

/// Millimetres to centimetres.
const CM: f64 = 0.1;

/// The files beside the one being read that the page has given, by name; and
/// those that were asked for and weren't among them.
#[derive(Debug, Default)]
pub struct Beside {
    pub files: HashMap<String, Vec<u8>>,
    pub wanted: RefCell<Vec<String>>,
}

/// A file's own name, whatever folders its path goes through.
pub fn name_of(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

impl Companions for Beside {
    fn open(&self, _anchor: Option<&str>, path: &str, max: u64) -> Result<Companion, CompanionError> {
        let name = name_of(path).to_lowercase();
        match self.files.get(&name) {
            Some(bytes) if bytes.len() as u64 <= max => Ok(Companion { id: name, bytes: bytes.clone() }),
            Some(_) => Err(CompanionError::Unread("it is too large".into())),
            None => {
                let mut wanted = self.wanted.borrow_mut();
                let own = name_of(path).to_owned();
                if !own.is_empty() && !wanted.contains(&own) {
                    wanted.push(own);
                }
                Err(CompanionError::NotFound)
            }
        }
    }
    fn locate(&self, anchor: Option<&str>, path: &str) -> Result<String, CompanionError> {
        self.open(anchor, path, u64::MAX).map(|companion| companion.id)
    }
}

/// Reads a file of a format, by cadmpeg's name for it.
pub fn open(bytes: &[u8], format: &str, beside: &Beside) -> Result<(CadIr, Value), String> {
    let codec = crate::formats::reader(format).ok_or("this module has no reader for it")?;
    let policy = limits();
    let arena = DecodeArena::new();
    let image: Arc<[u8]> = bytes.into();
    let ctx = DecodeContext::new(&arena, &policy, DecodeDemand::at(DecodeDepth::Geometry)).with_companions(beside).with_source_image(Arc::clone(&image));
    let mut buffer = Vec::new();
    ctx.complete_input(&mut Cursor::new(bytes), &mut buffer).map_err(|error| error.to_string())?;
    let read = codec.decode_with_context(&ctx, View::over_retained(&image), &Default::default(), ContentDigest::Omit);
    ctx.finish_session().map_err(|error| error.to_string())?;
    let (ir, report, _) = read
        .map_err(|failure| match failure {
            DecodeFailure::Codec(error) => error.to_string(),
            other => other.to_string(),
        })?
        .into_parts();
    let losses: Vec<Value> = report
        .losses
        .iter()
        .filter(|loss| loss.severity >= Severity::Warning)
        .take(200)
        .map(|loss| json!({ "severity": loss.severity.to_string(), "message": loss.message }))
        .collect();
    Ok((ir, json!({ "losses": losses })))
}

/// What a page can take: WebAssembly has 4 GB at the very most.
pub fn limits() -> DecodePolicy {
    let mut policy = DecodePolicy::desktop();
    policy.limits.max_input_bytes = 1 << 30;
    policy.limits.max_decompressed_bytes_total = 2 << 30;
    policy.limits.max_decompressed_bytes_per_expand = 1 << 30;
    policy.limits.max_retained_bytes = 1 << 30;
    policy.limits.max_entities = 16_000_000;
    policy
}

/// Something to draw: a body, or a mesh that is no body's.
enum Drawn {
    Body(usize),
    Mesh(usize),
}

/// A document with what is looked up in it, which borrows from it.
pub struct Model {
    /// Some until it is dropped, which it is before what it borrows from.
    looks: Option<Looks<'static>>,
    ir: *mut CadIr,
    drawn: Vec<Drawn>,
}

struct Looks<'a> {
    ir: &'a CadIr,
    places: Places<'a>,
    display: DisplayIndex<'a>,
    tessellator: RefCell<Tessellator<'a>>,
}

impl Drop for Model {
    fn drop(&mut self) {
        self.looks = None;
        // SAFETY: `new` made it with `Box::into_raw`, and nothing borrows it now.
        drop(unsafe { Box::from_raw(self.ir) });
    }
}

fn rgba(color: Color) -> Value {
    json!([color.r(), color.g(), color.b(), color.a()])
}

impl Model {
    /// The model, and what it holds: `parts` as { name, bodies, children, file }
    /// with the first the whole of it, `bodies` as { name, color, hidden, faces }.
    pub fn new(ir: CadIr) -> (Self, Value) {
        let owned = Box::into_raw(Box::new(ir));
        // SAFETY: it stays where it is, unchanged, until the model is dropped.
        let ir: &'static CadIr = unsafe { &*owned };
        let display = DisplayIndex::of(ir);
        let places = Places::of(ir);
        let mut drawn = Vec::new();
        let mut about = Vec::new();
        let mut of_body: HashMap<&BodyId, usize> = HashMap::new();
        for (k, body) in ir.geometry.bodies.iter().enumerate() {
            of_body.insert(&body.id, drawn.len());
            drawn.push(Drawn::Body(k));
            about.push(json!({
                "name": body.name,
                "color": display.color(&body.id).map(rgba),
                "hidden": !display.is_shown(&body.id),
                "faces": places.faces_of(&body.id).count(),
            }));
        }
        // Meshes that are a part's own shape; and those that only show one,
        // where that is all there is of it.
        let meshed: HashSet<&BodyId> = ir.model.tessellations.iter().filter_map(|mesh| mesh.of.body()).collect();
        let solid: HashSet<&ProductDefinitionId> = ir
            .model
            .product_definitions
            .iter()
            .filter(|part| part.listed_bodies().any(|body| meshed.contains(body) || places.faces_of(body).next().is_some()))
            .map(|part| &part.id)
            .collect();
        let mut of_part: HashMap<&ProductDefinitionId, Vec<usize>> = HashMap::new();
        for (k, mesh) in ir.model.tessellations.iter().enumerate() {
            let (part, name, color, shown) = match &mesh.of {
                Meshed::Definition { definition, name, color, visible, .. } => (definition, name.as_ref().map(ToString::to_string), *color, *visible != Some(false)),
                Meshed::Display { definition } if !solid.contains(definition) => (definition, None, None, true),
                _ => continue,
            };
            of_part.entry(part).or_default().push(drawn.len());
            drawn.push(Drawn::Mesh(k));
            about.push(json!({
                "name": name,
                "color": color.or_else(|| display.color(&mesh.id)).map(rgba),
                "hidden": !(shown && display.is_shown(&mesh.id)),
                "faces": mesh.triangle_count() / 50 + 1,
            }));
        }

        // The parts, the design itself first.
        let definitions = &ir.model.product_definitions;
        let occurrences: HashMap<&OccurrenceId, _> = ir.model.occurrences.iter().map(|one| (&one.id, one)).collect();
        let first = definitions.iter().position(|part| part.is_root());
        let order: Vec<usize> = first.into_iter().chain((0..definitions.len()).filter(|k| Some(*k) != first)).collect();
        let place_of: HashMap<&ProductDefinitionId, usize> = order.iter().enumerate().map(|(place, k)| (&definitions[*k].id, place)).collect();
        let mut listed = HashSet::new();
        let mut parts: Vec<Value> = order
            .iter()
            .map(|k| {
                let part = &definitions[*k];
                let mut bodies: Vec<usize> = part.bodies.iter().filter_map(|id| of_body.get(id).copied()).collect();
                bodies.extend(of_part.remove(&part.id).unwrap_or_default());
                listed.extend(bodies.iter().copied());
                let children: Vec<Value> = part
                    .occurrences
                    .iter()
                    .filter_map(|id| occurrences.get(id))
                    .filter(|one| one.suppressed != Some(true))
                    .filter_map(|one| {
                        let of = *place_of.get(&one.prototype)?;
                        Some(json!({ "of": of, "name": one.name, "hidden": one.visible == Some(false) || !display.is_shown(&one.id), "matrix": matrix(one.transform) }))
                    })
                    .collect();
                let file = match &part.storage {
                    Storage::External(file) => file.path.as_ref().map(|path| name_of(path.as_str()).to_owned()),
                    _ => None,
                };
                json!({ "name": part.label.as_ref().or(part.source_name.as_ref()).or(part.title.as_ref()), "bodies": bodies, "children": children, "file": file })
            })
            .collect();
        // What no part lists is the design's own.
        let loose: Vec<usize> = (0..drawn.len()).filter(|k| !listed.contains(k)).collect();
        if parts.is_empty() {
            parts.push(json!({ "name": null, "bodies": [], "children": [], "file": null }));
        }
        if !loose.is_empty() {
            if let Some(own) = parts[0]["bodies"].as_array_mut() {
                own.extend(loose.into_iter().map(Value::from));
            }
        }

        let attributes: Vec<Value> = ir.source.iter().flat_map(|source| &source.attributes).take(200).map(|(key, value)| json!([key.as_str(), value.chars().take(300).collect::<String>()])).collect();
        let contents = json!({
            "parts": parts,
            "bodies": about,
            "up": ir.up_axis,
            "attributes": attributes,
            "dialect": ir.source.as_ref().and_then(|source| source.dialect()).map(|dialect| dialect.dialect().to_string()),
            "picture": picture(ir).is_some(),
        });
        let options = Options { chord: fineness(ir), angle: 0.35, pcurve_tolerance: None, max_vertices: 200_000 };
        let looks = Looks { ir, places, display, tessellator: RefCell::new(Tessellator::new(ir, options)) };
        (Self { looks: Some(looks), ir: owned, drawn }, contents)
    }

    /// The picture saved in the file, if there is one.
    pub fn picture(&self) -> Option<Vec<u8>> {
        picture(self.looks.as_ref()?.ir)
    }

    pub fn shape(&self, k: usize) -> Option<Vec<f64>> {
        let Drawn::Body(k) = self.drawn.get(k)? else { return None };
        let Looks { ir, places, .. } = self.looks.as_ref()?;
        crate::shape::numbers(ir, places, &ir.geometry.bodies[*k].id)
    }

    pub fn mesh(&self, k: usize) -> Option<Mesh> {
        let mut out = Mesh::default();
        let looks = self.looks.as_ref()?;
        match self.drawn.get(k)? {
            Drawn::Mesh(k) => out.add(&looks.ir.model.tessellations[*k], None),
            Drawn::Body(k) => looks.body(&looks.ir.geometry.bodies[*k], &mut out),
        }
        Some(out)
    }
}

impl Looks<'_> {
    fn body(&self, body: &Body, out: &mut Mesh) {
        let Self { places, display, .. } = self;
        let faces: Vec<&Face> = places.faces_of(&body.id).collect();
        let mut own: Vec<&Tessellation> = Vec::new();
        for mesh in &self.ir.model.tessellations {
            if mesh.of.body() == Some(&body.id) {
                own.push(mesh);
            }
        }
        if !faces.is_empty() {
            let ids: Vec<_> = faces.iter().map(|face| &face.id).collect();
            let meshes = self.tessellator.borrow_mut().faces(&ids);
            let failed: Vec<String> = meshes.iter().filter_map(|mesh| mesh.as_ref().err().map(ToString::to_string)).collect();
            // The file's own mesh of it is better than half of it.
            if failed.is_empty() || own.is_empty() {
                out.missing = failed;
                let mut drawn = HashSet::new();
                for (face, mesh) in faces.iter().zip(meshes) {
                    let Ok(mesh) = mesh else { continue };
                    out.start(display.stated(&face.id).and_then(|look| look.color).or(face.color), known(places, face));
                    for triangle in &mesh.triangles {
                        for &corner in triangle {
                            out.corner(mesh.positions[corner], mesh.normals[corner]);
                        }
                    }
                    for trace in &mesh.coedges {
                        let Some(edge) = places.coedges.get(trace.coedge.as_str()).map(|coedge| coedge.edge.as_str()) else { continue };
                        if drawn.insert(edge) {
                            out.line(&trace.points);
                        }
                    }
                }
                out.put(body.transform);
                return;
            }
        }
        for mesh in own {
            out.add(mesh, display.color(&mesh.id));
        }
        self.wires(body, out);
        out.put(body.transform);
    }

    /// The edges of a body that no face has.
    fn wires(&self, body: &Body, out: &mut Mesh) {
        let places = &self.places;
        let index = ModelIndex::new_model_only(self.ir);
        let shells: HashMap<&str, _> = self.ir.geometry.shells.iter().map(|shell| (shell.id.as_str(), shell)).collect();
        for shell in places.regions.get(&body.id).into_iter().flatten().flat_map(|region| region.stated_shells()).filter_map(|id| shells.get(id.as_str())) {
            for edge in shell.wire_edges().filter_map(|id| places.edges.get(id)) {
                let ends = edge.ends.as_ref().and_then(|ends| Some((*places.points.get(ends.start.as_str())?, *places.points.get(ends.end.as_str())?)));
                let Some(curve) = edge.carrier.curve() else { continue };
                let geometry = places.curve(curve);
                let (from, to) = crate::shape::run(edge, geometry, ends);
                if let (Some(SolvedCurveGeometry::Line(_)), Some((a, b))) = (geometry, ends) {
                    out.line(&[a, b]);
                    continue;
                }
                out.line(&sampled(&index, curve, geometry, from, to));
            }
        }
    }
}

fn sampled(index: &ModelIndex, curve: &CurveId, geometry: Option<&SolvedCurveGeometry>, from: f64, to: f64) -> Vec<Point3> {
    let steps = match geometry {
        Some(SolvedCurveGeometry::Nurbs(spline)) => (spline.pole_count() * 8).clamp(16, 2000),
        _ => 64,
    };
    (0..=steps).filter_map(|k| model_curve_point_by_id(EvaluationAdmission::Standard, index, curve, from + (to - from) * k as f64 / steps as f64).ok().map(|p| p.get())).collect()
}

/// How far a mesh can be from its shape: a share of how big all of it is.
fn fineness(ir: &CadIr) -> f64 {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for one in &ir.geometry.points {
        let p = one.position().get();
        for (k, v) in [p.x, p.y, p.z].into_iter().enumerate() {
            lo[k] = lo[k].min(v);
            hi[k] = hi[k].max(v);
        }
    }
    let size = (0..3).map(|k| (hi[k] - lo[k]).max(0.0).powi(2)).sum::<f64>().sqrt();
    if size.is_finite() && size > 0.0 { (size * 1e-3).clamp(1e-3, 2.0) } else { 0.05 }
}

/// A part's place as sixteen numbers, column by column, in centimetres.
fn matrix(place: Option<Transform>) -> Option<[f64; 16]> {
    let rows = place?.affine_rows();
    let mut out = [0.0; 16];
    for (r, row) in rows.iter().enumerate() {
        for (c, value) in row.iter().enumerate() {
            out[c * 4 + r] = if c == 3 { value * CM } else { *value };
        }
    }
    out[15] = 1.0;
    Some(out)
}

fn picture(ir: &CadIr) -> Option<Vec<u8>> {
    let mut best: Option<&[u8]> = None;
    for asset in &ir.model.assets {
        let AssetContent::Embedded { data } = &asset.content else { continue };
        let bytes: &[u8] = data.as_bytes();
        let drawn = bytes.starts_with(b"\x89PNG") || bytes.starts_with(&[0xff, 0xd8, 0xff]) || bytes.starts_with(b"BM") || bytes.starts_with(b"GIF8");
        if drawn && best.is_none_or(|other| other.len() < bytes.len()) {
            best = Some(bytes);
        }
    }
    best.map(<[u8]>::to_vec)
}

/// A face's surface as nine numbers: its kind (0 for one with no name), a point,
/// a direction and two sizes, in centimetres.
fn known(places: &Places, face: &Face) -> [f64; 9] {
    let Some(surface) = places.surfaces.get(&face.surface) else { return [0.0; 9] };
    let geometry = match &surface.geometry {
        SurfaceGeometry::Solved(solved) | SurfaceGeometry::Procedural { cache: Some(solved), .. } => solved,
        SurfaceGeometry::Procedural { .. } => return [0.0; 9],
    };
    let made = |kind: f64, p: Point3, v: Vector3, a: f64, b: f64| [kind, p.x * CM, p.y * CM, p.z * CM, v.x, v.y, v.z, a, b];
    match geometry {
        SolvedSurfaceGeometry::Plane(one) => made(1.0, one.origin().get(), *one.frame().axis().as_raw(), 0.0, 0.0),
        SolvedSurfaceGeometry::Cylinder(one) => made(2.0, one.origin().get(), *one.frame().axis().as_raw(), one.radius().get() * CM, 0.0),
        SolvedSurfaceGeometry::Cone(one) => made(3.0, one.origin().get(), *one.frame().axis().as_raw(), one.half_angle().get().abs(), 0.0),
        SolvedSurfaceGeometry::Sphere(one) => made(4.0, one.center().get(), *one.frame().axis().as_raw(), one.radius().get().abs() * CM, 0.0),
        SolvedSurfaceGeometry::Torus(one) => made(5.0, one.center().get(), *one.frame().axis().as_raw(), one.major_radius().get() * CM, one.minor_radius().get().abs() * CM),
        _ => [0.0; 9],
    }
}

/// A body's triangles with their normals and the lines of its edges, in
/// millimetres until `put`.
#[derive(Default)]
pub struct Mesh {
    pub triangles: Vec<f32>,
    pub normals: Vec<f32>,
    pub face_starts: Vec<u32>,
    /// Three numbers a face, the first below 0 for one with no colour.
    pub face_colors: Vec<f64>,
    pub face_surfaces: Vec<f64>,
    pub edges: Vec<f32>,
    pub edge_starts: Vec<u32>,
    /// One for each corner of `triangles`, or none.
    pub colors: Vec<f32>,
    /// How many faces couldn't be meshed.
    pub missing: Vec<String>,
}

impl Mesh {
    fn start(&mut self, color: Option<Color>, surface: [f64; 9]) {
        self.face_starts.push((self.triangles.len() / 9) as u32);
        self.face_colors.extend(color.map_or([-1.0; 3], |color| [color.r(), color.g(), color.b()]));
        self.face_surfaces.extend(surface);
    }
    fn corner(&mut self, p: Point3, n: Vector3) {
        self.triangles.extend([p.x as f32, p.y as f32, p.z as f32]);
        self.normals.extend([n.x as f32, n.y as f32, n.z as f32]);
    }
    fn line(&mut self, points: &[Point3]) {
        if points.len() < 2 {
            return;
        }
        self.edge_starts.push((self.edges.len() / 6) as u32);
        for pair in points.windows(2) {
            self.edges.extend([pair[0].x as f32, pair[0].y as f32, pair[0].z as f32, pair[1].x as f32, pair[1].y as f32, pair[1].z as f32]);
        }
    }

    /// A mesh that the file has.
    fn add(&mut self, mesh: &Tessellation, color: Option<Color>) {
        let points: Vec<Point3> = mesh.vertices().into_iter().map(|p| p.get()).collect();
        let triangles = mesh.triangles();
        let corners = mesh.per_corner_normals();
        let vertices = mesh.vertex_normals();
        // Its faces, where it says which triangles are whose.
        let groups = mesh.triangle_groups();
        let mut order: Vec<usize> = Vec::with_capacity(triangles.len());
        let mut starts = HashSet::new();
        for group in groups {
            starts.insert(order.len());
            order.extend(group.triangles.iter().map(|k| *k as usize));
        }
        if order.len() != triangles.len() {
            order = (0..triangles.len()).collect();
            starts = HashSet::from([0]);
        }
        if order.is_empty() {
            return;
        }
        let painted = mesh.colors();
        for (place, k) in order.into_iter().enumerate() {
            if starts.contains(&place) {
                self.start(color, [0.0; 9]);
            }
            let Some(triangle) = triangles.get(k) else { continue };
            let [a, b, c] = triangle.map(|k| points[k as usize]);
            let flat = (Vector3::new(b.x - a.x, b.y - a.y, b.z - a.z)).cross(Vector3::new(c.x - a.x, c.y - a.y, c.z - a.z));
            for (j, corner) in triangle.iter().enumerate() {
                let normal = corners.get(k * 3 + j).or_else(|| vertices.get(*corner as usize)).map_or(flat, |n| n.get());
                self.corner(points[*corner as usize], normal);
                if let Some(paint) = painted {
                    let at = match paint.addressing {
                        ColorAddressing::Vertex => *corner as usize,
                        ColorAddressing::Corner => k * 3 + j,
                        ColorAddressing::Triangle => k,
                    };
                    let one = paint.values.get(at).copied();
                    self.colors.extend(one.map_or([0.63; 3], |color| [color.r() as f32, color.g() as f32, color.b() as f32]));
                }
            }
        }
        for [a, b] in mesh.feature_edges() {
            self.line(&[points[*a as usize], points[*b as usize]]);
        }
    }

    /// Puts it where the body is, in centimetres, with its normals one long.
    fn put(&mut self, place: Option<Transform>) {
        let Some(place) = place else { return };
        let rows = place.affine_rows();
        let at = |v: &mut [f32], shift: f64| {
            let p = [f64::from(v[0]), f64::from(v[1]), f64::from(v[2])];
            for (k, row) in rows.iter().enumerate() {
                v[k] = (row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + row[3] * shift) as f32;
            }
        };
        for v in self.triangles.chunks_exact_mut(3) {
            at(v, 1.0);
        }
        for v in self.edges.chunks_exact_mut(3) {
            at(v, 1.0);
        }
        for v in self.normals.chunks_exact_mut(3) {
            at(v, 0.0);
        }
        // (What its faces are was said of where they were.)
        self.face_surfaces.fill(0.0);
    }

    pub fn finish(&mut self) {
        for v in self.triangles.iter_mut().chain(&mut self.edges) {
            *v *= CM as f32;
        }
        for v in self.normals.chunks_exact_mut(3) {
            let long = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
            if long > 0.0 {
                v.iter_mut().for_each(|x| *x /= long);
            }
        }
    }
}
