//! What a file that cadmpeg read has to draw: its parts and where they are, as
//! JSON, and its bodies' meshes one at a time.

use std::cell::{OnceCell, RefCell};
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
use cadmpeg_ir::ids::{BodyId, CurveId, EdgeId, FaceId, OccurrenceId, ProductDefinitionId};
use cadmpeg_ir::index::ModelIndex;
use cadmpeg_ir::math::{Point3, Vector3};
use cadmpeg_ir::scalar::FiniteVector3;
use cadmpeg_ir::products::{ProductDefinitionKind, Storage};
use cadmpeg_ir::report::Severity;
use cadmpeg_ir::tessellation::{ColorAddressing, Meshed, Tessellation};
use cadmpeg_ir::topology::{Body, Color, Face, LoopBoundary};
use cadmpeg_ir::transform::Transform;
use cadmpeg_ir::CadIr;
use cadmpeg_tessellate::{Options, Tessellator};
use serde_json::{json, Value};

use crate::mend::mend;
use crate::shape::Places;

/// Millimetres to centimetres.
const CM: f64 = 0.1;

/// The files beside the one being read that the page has given, by name; and
/// those that were asked for and weren't among them.
#[derive(Debug, Default)]
pub struct Beside {
    pub files: HashMap<String, Vec<u8>>,
    pub wanted: RefCell<Vec<String>>,
    /// Whether each edge needs its exact curve, as an export does. For drawing,
    /// a line is enough, and far quicker.
    pub exact: bool,
}

/// The files that a part of a CATIA assembly can be in: its number is all that
/// is known of it, and CATIA names a file after that unless told otherwise.
fn catia_files(number: &str, kind: Option<&ProductDefinitionKind>) -> Vec<String> {
    let mut endings = ["CATPart", "CATProduct"];
    if kind == Some(&ProductDefinitionKind::Assembly) {
        endings.reverse();
    }
    endings.map(|ending| format!("{number}.{ending}")).to_vec()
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

/// Reads a file of a format, by cadmpeg's name for it. Gives how many of its
/// faces the reader had to leave out, too.
pub fn open(bytes: &[u8], format: &str, beside: &Beside) -> Result<(CadIr, usize), String> {
    #[cfg(feature = "catia")]
    if let Ok(mut set) = cadmpeg_codec_catia::FOR_DRAWING.lock() {
        *set = (!beside.exact).then_some(|ir, shown| mend(ir, fineness(ir), Some(shown)));
    }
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
    // (A face that has no edges at all in the file is one of its construction.)
    let lost: HashSet<&str> = report
        .losses
        .iter()
        .filter(|loss| loss.severity >= Severity::Warning && !loss.message.contains("missing_loops"))
        .filter_map(|loss| loss.message.strip_prefix("record ")?.split(' ').next())
        .filter(|record| record.contains(":face"))
        .collect();
    let lost = lost.len();
    Ok((ir, lost))
}

/// Reads just the mesh that a file has of itself, if this can for its format:
/// something to show while the rest is read.
pub fn glance(bytes: &[u8], format: &str) -> Option<CadIr> {
    #[cfg(feature = "catia")]
    if format == "catia" {
        let policy = limits();
        let arena = DecodeArena::new();
        let image: Arc<[u8]> = bytes.into();
        let ctx = DecodeContext::new(&arena, &policy, DecodeDemand::at(DecodeDepth::Geometry));
        ctx.complete_input(&mut Cursor::new(bytes), &mut Vec::new()).ok()?;
        return cadmpeg_codec_catia::shown(&ctx, View::over_retained(&image)).ok().filter(|ir| !ir.model.tessellations.is_empty());
    }
    let _ = (bytes, format);
    None
}

/// What a page can take: WebAssembly has 4 GB at the very most.
pub fn limits() -> DecodePolicy {
    let mut policy = DecodePolicy::desktop();
    policy.limits.max_input_bytes = 1 << 30;
    policy.limits.max_decompressed_bytes_total = 2 << 30;
    policy.limits.max_decompressed_bytes_per_expand = 1 << 30;
    policy.limits.max_retained_bytes = 2 << 30;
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
    /// Each edge's number, for whoever puts pieces of a body together.
    edges: HashMap<&'a str, u32>,
    /// The file's own meshes of a body, by its id.
    meshed: HashMap<&'a BodyId, Vec<&'a Tessellation>>,
    /// How near two points of a line can be.
    least: f64,
    /// Those meshes, face by face. (Made when a face first needs it.)
    saved: OnceCell<Saved<'a>>,
}

/// Where the file's own meshes have a face: which mesh, and its triangles there.
struct Saved<'a> {
    meshes: Vec<Corners<'a>>,
    faces: HashMap<&'a FaceId, (usize, &'a [u32])>,
}

/// A mesh of the file's, one triangle at a time.
struct Corners<'a> {
    mesh: &'a Tessellation,
    points: Vec<Point3>,
    triangles: Vec<[u32; 3]>,
    normals: Vec<FiniteVector3>,
    /// Whether `normals` has one for each corner of each triangle, and not one
    /// for each point.
    folded: bool,
}

impl<'a> Corners<'a> {
    fn of(mesh: &'a Tessellation) -> Self {
        let own = mesh.per_corner_normals();
        let folded = !own.is_empty();
        Self { mesh, points: mesh.vertices().into_iter().map(|p| p.get()).collect(), triangles: mesh.triangles(), normals: if folded { own } else { mesh.vertex_normals() }, folded }
    }

    /// The k-th triangle's corners, each with which point it is and its normal.
    fn of_triangle(&self, k: usize) -> Option<[(usize, Point3, Vector3); 3]> {
        let triangle = self.triangles.get(k)?.map(|corner| corner as usize);
        let points = triangle.map(|corner| self.points[corner]);
        let flat = flat_normal(points);
        let normal = |j: usize| self.normals.get(if self.folded { k * 3 + j } else { triangle[j] }).map_or(flat, |n| n.get());
        Some([0, 1, 2].map(|j| (triangle[j], points[j], normal(j))))
    }
}

/// Which of a body's faces to mesh: some of them, or the file's own mesh of it.
#[derive(Clone, Copy)]
pub enum Piece {
    Faces(usize, usize),
    Own,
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
    /// with the first the whole of it, `bodies` as { name, color, hidden, faces,
    /// own }, `faces` being how many it has exactly and `own` whether the file
    /// has a mesh of it too.
    pub fn new(mut ir: CadIr) -> (Self, Value) {
        let chord = fineness(&ir);
        mend(&mut ir, chord, None);
        let owned = Box::into_raw(Box::new(ir));
        // SAFETY: it stays where it is, unchanged, until the model is dropped.
        let ir: &'static CadIr = unsafe { &*owned };
        let display = DisplayIndex::of(ir);
        let places = Places::of(ir);
        let mut drawn = Vec::new();
        let mut about = Vec::new();
        let mut of_body: HashMap<&BodyId, usize> = HashMap::new();
        let mut own_meshes: HashMap<&BodyId, Vec<&Tessellation>> = HashMap::new();
        for mesh in &ir.model.tessellations {
            if let Some(body) = mesh.of.body() {
                own_meshes.entry(body).or_default().push(mesh);
            }
        }
        for (k, body) in ir.geometry.bodies.iter().enumerate() {
            of_body.insert(&body.id, drawn.len());
            drawn.push(Drawn::Body(k));
            about.push(json!({
                "name": body.name,
                "color": display.color(&body.id).map(rgba),
                "hidden": !display.is_shown(&body.id),
                "faces": places.faces_of(&body.id).count(),
                "own": own_meshes.contains_key(&body.id),
            }));
        }
        // Meshes that are a part's own shape; and those that only show one,
        // where that is all there is of it.
        let solid: HashSet<&ProductDefinitionId> = ir
            .model
            .product_definitions
            .iter()
            .filter(|part| part.listed_bodies().any(|body| own_meshes.contains_key(body) || places.faces_of(body).next().is_some()))
            .map(|part| &part.id)
            .collect();
        let mut of_part: HashMap<&ProductDefinitionId, Vec<usize>> = HashMap::new();
        for (k, mesh) in ir.model.tessellations.iter().enumerate() {
            let (part, name, color, shown) = match &mesh.of {
                // (As all is that a glance at a file gives.)
                Meshed::Unresolved if ir.geometry.bodies.is_empty() && ir.model.product_definitions.is_empty() => (None, None, None, true),
                Meshed::Definition { definition, name, color, visible, .. } => (Some(definition), name.as_ref().map(ToString::to_string), *color, *visible != Some(false)),
                Meshed::Display { definition } if !solid.contains(definition) => (Some(definition), None, None, true),
                _ => continue,
            };
            if let Some(part) = part {
                of_part.entry(part).or_default().push(drawn.len());
            }
            drawn.push(Drawn::Mesh(k));
            about.push(json!({
                "name": name,
                "color": color.or_else(|| display.color(&mesh.id)).map(rgba),
                "hidden": !(shown && display.is_shown(&mesh.id)),
                "faces": 0,
                "own": true,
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
                let files = match (&part.storage, &part.part_number) {
                    (Storage::External(file), number) => match (&file.path, number) {
                        (Some(path), _) => vec![name_of(path.as_str()).to_owned()],
                        (None, Some(number)) if ir.source.as_ref().is_some_and(|source| source.format() == "catia") => catia_files(number, part.kind.as_ref()),
                        _ => Vec::new(),
                    },
                    _ => Vec::new(),
                };
                json!({ "name": part.label.as_ref().or(part.source_name.as_ref()).or(part.title.as_ref()).or(part.part_number.as_ref()), "bodies": bodies, "children": children, "files": files })
            })
            .collect();
        // What no part lists is the design's own.
        let loose: Vec<usize> = (0..drawn.len()).filter(|k| !listed.contains(k)).collect();
        if parts.is_empty() {
            parts.push(json!({ "name": null, "bodies": [], "children": [], "files": [] }));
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
        let edges = ir.geometry.edges.iter().enumerate().map(|(k, edge)| (edge.id.as_str(), k as u32)).collect();
        // (A circle has 48 sides or more, as in unc's own readers.)
        let options = Options { chord, angle: std::f64::consts::PI / 24.0, pcurve_tolerance: None, max_vertices: 200_000 };
        let looks = Looks { ir, places, display, tessellator: RefCell::new(Tessellator::new(ir, options)), edges, meshed: own_meshes, least: (chord * 0.6).min(0.1), saved: OnceCell::new() };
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

    /// The k-th thing to draw, or a piece of it. A body without exact faces is
    /// the file's own mesh of it whatever is asked for.
    pub fn mesh(&self, k: usize, piece: Piece) -> Option<Mesh> {
        let mut out = Mesh::default();
        let looks = self.looks.as_ref()?;
        match self.drawn.get(k)? {
            Drawn::Mesh(k) => out.add(&looks.ir.model.tessellations[*k], None),
            Drawn::Body(k) => looks.body(&looks.ir.geometry.bodies[*k], piece, &mut out),
        }
        Some(out)
    }
}

impl Looks<'_> {
    fn body(&self, body: &Body, piece: Piece, out: &mut Mesh) {
        let Self { places, display, .. } = self;
        let faces: Vec<&Face> = places.faces_of(&body.id).collect();
        if let (Piece::Faces(from, to), false) = (piece, faces.is_empty()) {
            let faces = &faces[from.min(faces.len())..to.min(faces.len())];
            let ids: Vec<_> = faces.iter().map(|face| &face.id).collect();
            let meshes = self.tessellator.borrow_mut().faces(&ids);
            let mut drawn = HashSet::new();
            let mut borrowed = Vec::new();
            for (face, mesh) in faces.iter().zip(meshes) {
                let mesh = match mesh {
                    Ok(mesh) => mesh,
                    Err(why) => {
                        // Any face is better as the file's own mesh has it than
                        // not there. (That one is far coarser, so only it.)
                        if self.saved(face, out) {
                            borrowed.push(*face);
                        } else {
                            out.missing.push(why.to_string());
                        }
                        continue;
                    }
                };
                out.start(display.stated(&face.id).and_then(|look| look.color).or(face.color), known(places, face));
                for triangle in &mesh.triangles {
                    let flat = flat_normal(triangle.map(|corner| mesh.positions[corner]));
                    let faces = triangle.iter().any(|&corner| mesh.normals[corner].dot(flat) > 0.0);
                    for &corner in triangle {
                        // (A corner on a fold has one normal for both sides.)
                        let normal = mesh.normals[corner];
                        let folded = faces && normal.dot(flat) < 0.8 * flat.norm();
                        out.corner(mesh.positions[corner], if folded { flat } else { normal });
                    }
                }
                for trace in &mesh.coedges {
                    let Some(edge) = places.coedges.get(trace.coedge.as_str()).map(|coedge| coedge.edge.as_str()) else { continue };
                    if drawn.insert(edge) {
                        out.line(&spaced(&trace.points, self.least), self.edges.get(edge).copied());
                    }
                }
            }
            // (The sides that they share with others are drawn by now.)
            let index = OnceCell::new();
            for id in borrowed.iter().flat_map(|face| face.loops.stated()) {
                let Some(LoopBoundary::Ring(ring)) = places.loops.get(id.as_str()).map(|one| &one.boundary) else { continue };
                for coedge in ring.coedges().iter().filter_map(|id| places.coedges.get(id.as_str())) {
                    if drawn.insert(coedge.edge.as_str()) {
                        let index = index.get_or_init(|| ModelIndex::new_model_only(self.ir));
                        let points = self.edge(index, &coedge.edge);
                        out.line(&spaced(&points, self.least), self.edges.get(coedge.edge.as_str()).copied());
                    }
                }
            }
        } else {
            for mesh in self.meshed.get(&body.id).into_iter().flatten() {
                out.add(mesh, display.color(&mesh.id));
            }
            self.wires(body, out);
        }
        out.put(body.transform);
    }

    /// The edges of a body that no face has.
    fn wires(&self, body: &Body, out: &mut Mesh) {
        let places = &self.places;
        let index = ModelIndex::new_model_only(self.ir);
        let shells: HashMap<&str, _> = self.ir.geometry.shells.iter().map(|shell| (shell.id.as_str(), shell)).collect();
        for shell in places.regions.get(&body.id).into_iter().flatten().flat_map(|region| region.stated_shells()).filter_map(|id| shells.get(id.as_str())) {
            for edge in shell.wire_edges() {
                out.line(&self.edge(&index, edge), None);
            }
        }
    }

    /// Points along an edge, or none where its curve isn't known.
    fn edge(&self, index: &ModelIndex, edge: &EdgeId) -> Vec<Point3> {
        let places = &self.places;
        let Some(edge) = places.edges.get(edge) else { return vec![] };
        let ends = edge.ends.as_ref().and_then(|ends| Some((*places.points.get(ends.start.as_str())?, *places.points.get(ends.end.as_str())?)));
        let Some(curve) = edge.carrier.curve() else { return vec![] };
        let geometry = places.curve(curve);
        if let (Some(SolvedCurveGeometry::Line(_)), Some((a, b))) = (geometry, ends) {
            return vec![a, b];
        }
        let (from, to) = crate::shape::run(edge, geometry, ends);
        sampled(index, curve, geometry, from, to)
    }

    /// A face as the file's own mesh has it, if that says which triangles are
    /// the face's.
    fn saved(&self, face: &Face, out: &mut Mesh) -> bool {
        let saved = self.saved.get_or_init(|| {
            let meshes: Vec<Corners> = self.meshed.values().flatten().map(|mesh| Corners::of(mesh)).collect();
            let faces = meshes.iter().enumerate().flat_map(|(k, one)| one.mesh.triangle_groups().iter().filter_map(move |group| Some((group.face.as_ref()?, (k, group.triangles.as_slice()))))).collect();
            Saved { meshes, faces }
        });
        let Some((k, triangles)) = saved.faces.get(&face.id).filter(|(_, triangles)| !triangles.is_empty()) else { return false };
        let look = self.display.stated(&face.id).and_then(|look| look.color).or(face.color).or_else(|| self.display.color(&saved.meshes[*k].mesh.id));
        out.start(look, [0.0; 9]);
        for triangle in triangles.iter() {
            for (_, point, normal) in saved.meshes[*k].of_triangle(*triangle as usize).into_iter().flatten() {
                out.corner(point, normal);
            }
        }
        true
    }
}

fn sampled(index: &ModelIndex, curve: &CurveId, geometry: Option<&SolvedCurveGeometry>, from: f64, to: f64) -> Vec<Point3> {
    let steps = match geometry {
        Some(SolvedCurveGeometry::Nurbs(spline)) => (spline.pole_count() * 8).clamp(16, 2000),
        _ => 64,
    };
    (0..=steps).filter_map(|k| model_curve_point_by_id(EvaluationAdmission::Standard, index, curve, from + (to - from) * k as f64 / steps as f64).ok().map(|p| p.get())).collect()
}

/// A triangle's own normal, as long as twice its area.
fn flat_normal([a, b, c]: [Point3; 3]) -> Vector3 {
    Vector3::new(b.x - a.x, b.y - a.y, b.z - a.z).cross(Vector3::new(c.x - a.x, c.y - a.y, c.z - a.z))
}

/// A line without the points nearer than that to the one before, and none for
/// one that is no longer than that in all. (How deep a piece with next to no
/// length is can't be told, so a page draws some of them in front of what hides
/// them.)
fn spaced(points: &[Point3], least: f64) -> Vec<Point3> {
    let Some((&last, rest)) = points.split_last() else { return vec![] };
    let mut kept: Vec<Point3> = Vec::with_capacity(points.len());
    for &point in rest {
        if kept.last().is_none_or(|before| before.distance(point) > least) {
            kept.push(point);
        }
    }
    // (It ends where it did.)
    while kept.len() > 1 && kept.last().is_some_and(|before| before.distance(last) <= least) {
        kept.pop();
    }
    if kept.len() > 1 || kept.first().is_some_and(|first| first.distance(last) > least) {
        kept.push(last);
    }
    kept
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
    // (Half a millimetre is enough for all but a building or a ship.)
    if size.is_finite() && size > 0.0 { (size * 2.5e-4).clamp(2.5e-4, (size * 2.5e-5).max(0.5)) } else { 0.05 }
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
    /// Which edge of the file each of those is, u32::MAX for one that is none.
    pub edge_numbers: Vec<u32>,
    /// One for each corner of `triangles`, or none.
    pub colors: Vec<f32>,
    /// Why each face that couldn't be meshed wasn't.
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
    fn line(&mut self, points: &[Point3], edge: Option<u32>) {
        if points.len() < 2 {
            return;
        }
        self.edge_starts.push((self.edges.len() / 6) as u32);
        self.edge_numbers.push(edge.unwrap_or(u32::MAX));
        for pair in points.windows(2) {
            self.edges.extend([pair[0].x as f32, pair[0].y as f32, pair[0].z as f32, pair[1].x as f32, pair[1].y as f32, pair[1].z as f32]);
        }
    }

    /// A mesh that the file has.
    fn add(&mut self, mesh: &Tessellation, color: Option<Color>) {
        let corners = Corners::of(mesh);
        // Its faces, where it says which triangles are whose.
        let groups = mesh.triangle_groups();
        let mut order: Vec<usize> = Vec::with_capacity(corners.triangles.len());
        let mut starts = HashSet::new();
        for group in groups {
            starts.insert(order.len());
            order.extend(group.triangles.iter().map(|k| *k as usize));
        }
        if order.len() != corners.triangles.len() {
            order = (0..corners.triangles.len()).collect();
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
            for (j, (corner, point, normal)) in corners.of_triangle(k).into_iter().flatten().enumerate() {
                self.corner(point, normal);
                if let Some(paint) = painted {
                    let at = match paint.addressing {
                        ColorAddressing::Vertex => corner,
                        ColorAddressing::Corner => k * 3 + j,
                        ColorAddressing::Triangle => k,
                    };
                    let one = paint.values.get(at).copied();
                    self.colors.extend(one.map_or([0.63; 3], |color| [color.r() as f32, color.g() as f32, color.b() as f32]));
                }
            }
        }
        for [a, b] in mesh.feature_edges() {
            self.line(&[corners.points[*a as usize], corners.points[*b as usize]], None);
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
