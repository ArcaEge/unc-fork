//! What every format uses: measuring, exact parts, bodies from triangles.

use crate::buffers::*;
use unc_geometry::surfaces::{read_v3, Reader};
use unc_geometry::{bodies, clearance, measure, part, round, V3};

// ---------- measuring ----------

/// The shortest distance between two picks in the scratch buffer (see
/// measure.rs for the layout); the gap and the two points go to `out`.
#[no_mangle]
pub extern "C" fn closest_between() {
    unsafe { measure::closest_between(&SCRATCH, &mut OUT) }
}

/// The parts whose gaps are being measured, until each is let go: finding out
/// what their faces are is work that every pair of them shares.
static mut PARTS: Vec<Option<clearance::Part>> = Vec::new();

/// Takes in the part in the scratch buffer (see clearance.rs for the layout),
/// and gives the number to ask for it by.
#[no_mangle]
pub extern "C" fn clearance_part() -> usize {
    unsafe {
        let part = Some(clearance::Part::from(&SCRATCH));
        match PARTS.iter().position(Option::is_none) {
            Some(free) => {
                PARTS[free] = part;
                free
            }
            None => {
                PARTS.push(part);
                PARTS.len() - 1
            }
        }
    }
}
#[no_mangle]
pub extern "C" fn clearance_drop(part: usize) {
    unsafe {
        if let Some(part) = PARTS.get_mut(part) {
            *part = None;
        }
    }
}

/// The room between two of them. The numbers go to `result`, and the triangles
/// near the other part, with the gap at each corner, to `floats`. The first
/// `steps` numbers in the scratch buffer are where its colours change. Gives 0
/// where they aren't within `reach`.
#[no_mangle]
pub extern "C" fn clearance(one: usize, two: usize, room: f64, detail: f64, reach: f64, steps: usize) -> u32 {
    unsafe {
        let (Some(Some(one)), Some(Some(two))) = (PARTS.get(one), PARTS.get(two)) else { return 0 };
        clearance::clearance(one, two, &clearance::How { room, detail, reach, steps: &SCRATCH[..steps] }, &mut RESULT, &mut FLOATS) as u32
    }
}

// ---------- meshing a part (part.rs) ----------

fn read_opt_v3(r: &mut Reader) -> Option<V3> {
    if r.next() != 0.0 {
        Some(read_v3(r))
    } else {
        None
    }
}

fn read_list(r: &mut Reader) -> Vec<f64> {
    let n = r.count();
    r.take(n)
}

fn read_curve_spline(r: &mut Reader) -> part::CurveSpline {
    let degree = r.next();
    let knots = read_list(r);
    let control = read_list(r);
    let rational = r.next() != 0.0;
    let periodic = r.next() != 0.0;
    part::CurveSpline { degree, knots, control, rational, periodic }
}

/// Meshes the part in the scratch buffer, laid out as meshExactPart in
/// src/kernels/shared.js writes it. The triangles and normals go to `floats`, the face
/// starts to `wholes`, and `result` gets their counts, each face's place
/// among the part's faces, then how many were filled from their boundary.
#[no_mangle]
pub extern "C" fn mesh_part() {
    use part::{CurveDesc, Edge, FreeForm, PartFace, SurfaceDesc};
    let data = unsafe { &SCRATCH[..] };
    let mut r = Reader { data, at: 0 };
    let edge_count = r.count();
    let mut edges = Vec::with_capacity(edge_count);
    for _ in 0..edge_count {
        if r.next() != 0.0 {
            let n = r.count();
            edges.push(Edge::Points((0..n).map(|_| read_v3(&mut r)).collect()));
            continue;
        }
        let start = read_opt_v3(&mut r);
        let end = read_opt_v3(&mut r);
        let mid = read_opt_v3(&mut r);
        let quarter = read_opt_v3(&mut r);
        let sweep = r.next();
        let curve = match r.next() as u32 {
            1 => CurveDesc::Circle { origin: read_opt_v3(&mut r), normal: read_opt_v3(&mut r), radius: r.next() },
            2 => CurveDesc::Ellipse { origin: read_opt_v3(&mut r), normal: read_opt_v3(&mut r), major_axis: read_opt_v3(&mut r), major_radius: r.next(), minor_radius: r.next() },
            3 => CurveDesc::BCurve(if r.next() != 0.0 { Some(read_curve_spline(&mut r)) } else { None }),
            4 => CurveDesc::Line,
            _ => CurveDesc::None,
        };
        edges.push(Edge::Described { start, end, mid, quarter, curve, sweep });
    }
    let face_count = r.count();
    let mut faces = Vec::with_capacity(face_count);
    for id in 0..face_count {
        let loop_count = r.count();
        let mut loops = Vec::with_capacity(loop_count);
        for _ in 0..loop_count {
            let n = r.count();
            loops.push((0..n).map(|_| (r.next(), r.next() != 0.0)).collect());
        }
        let surface = match r.next() as u32 {
            0 => None,
            1 => Some(SurfaceDesc::Plane { origin: read_opt_v3(&mut r), normal: read_opt_v3(&mut r) }),
            2 => Some(SurfaceDesc::Cylinder { origin: read_opt_v3(&mut r), axis: read_opt_v3(&mut r), radius: r.next() }),
            3 => Some(SurfaceDesc::Cone { origin: read_opt_v3(&mut r), axis: read_opt_v3(&mut r), radius: r.next(), half_angle: r.next() }),
            4 => Some(SurfaceDesc::Sphere { origin: read_opt_v3(&mut r), radius: r.next() }),
            5 => Some(SurfaceDesc::Torus { origin: read_opt_v3(&mut r), axis: read_opt_v3(&mut r), major_radius: r.next(), minor_radius: r.next() }),
            6 => {
                let profile = if r.next() != 0.0 { Some(read_curve_spline(&mut r)) } else { None };
                Some(SurfaceDesc::Sweep { profile, direction: read_opt_v3(&mut r) })
            }
            _ => Some(SurfaceDesc::Other),
        };
        let spline = if r.next() != 0.0 {
            let (du, dv, nu, nv) = (r.next(), r.next(), r.next(), r.next());
            let rational = r.next() != 0.0;
            let u_knots = read_list(&mut r);
            let v_knots = read_list(&mut r);
            let periodic = [r.next() != 0.0, r.next() != 0.0];
            let points = read_list(&mut r);
            Some(FreeForm { du, dv, nu, nv, rational, u_knots, v_knots, periodic, points })
        } else {
            None
        };
        let box_ = if r.next() != 0.0 { Some([r.next(), r.next(), r.next(), r.next(), r.next(), r.next()]) } else { None };
        let area = r.next();
        let outside = r.next();
        let at = r.next();
        let finished = if at >= 0.0 { Some(at as usize) } else { None };
        faces.push(PartFace { id, loops, surface, spline, box_, area, outside, make: None, finished });
    }
    let finished = if r.next() != 0.0 {
        let triangles = read_list(&mut r);
        let normals = if r.next() != 0.0 { Some(read_list(&mut r)) } else { None };
        let face_starts = read_list(&mut r);
        Some(part::Finished { triangles, normals, face_starts })
    } else {
        None
    };
    let mesh = part::mesh_part(&faces, &edges, finished.as_ref());
    unsafe {
        RESULT = vec![mesh.triangles.len() as f64, mesh.normals.len() as f64, mesh.face_starts.len() as f64, mesh.face_ids.len() as f64];
        RESULT.extend(mesh.face_ids.iter().map(|&k| k as f64));
        RESULT.push(mesh.approximate as f64);
        FLOATS = mesh.triangles;
        FLOATS.extend_from_slice(&mesh.normals);
        WHOLES = mesh.face_starts;
    }
}

// ---------- bodies from triangles (bodies.rs) ----------

fn put_body(b: bodies::Body) {
    unsafe {
        RESULT = vec![
            (b.triangles.len()) as f64,
            if b.normals.is_some() { 1.0 } else { 0.0 },
            b.face_starts.len() as f64,
            if b.edges.is_some() { 1.0 } else { 0.0 },
            b.edges.as_ref().map(|e| e.len()).unwrap_or(0) as f64,
            b.edge_starts.len() as f64,
            b.order.len() as f64,
        ];
        RESULT.extend_from_slice(&b.face_starts);
        RESULT.extend_from_slice(&b.edge_starts);
        FLOATS = b.triangles;
        if let Some(n) = b.normals {
            FLOATS.extend_from_slice(&n);
        }
        if let Some(e) = b.edges {
            FLOATS.extend_from_slice(&e);
        }
        WHOLES = b.order;
    }
}

/// bodyFrom, from the scratch buffer: whether to work out edges, whether a
/// matrix follows (1) and its twelve numbers, then the meshes' count and
/// for each whether it has normals, its positions', corners' and faces'
/// counts, each face's first and last triangle, then its positions,
/// normals and corners. The body goes to `result`, `floats` and `wholes`
/// as bodyFrom in src/kernels/shared.js reads it.
#[no_mangle]
pub extern "C" fn body_from() {
    let data = unsafe { &SCRATCH[..] };
    let mut r = Reader { data, at: 0 };
    let with_edges = r.next() != 0.0;
    let matrix = if r.next() != 0.0 {
        let m = r.take(12);
        let mut out = [0.0; 12];
        out.copy_from_slice(&m);
        Some(out)
    } else {
        None
    };
    let count = r.count();
    let mut meshes = Vec::with_capacity(count);
    for _ in 0..count {
        let has_normal = r.next() != 0.0;
        let (np, ni, nf) = (r.count(), r.count(), r.count());
        let flat = r.take(nf * 2);
        let faces = flat.chunks_exact(2).map(|f| (f[0], f[1])).collect();
        let position = r.take(np).into_iter().map(|x| x as f32).collect();
        let normal = if has_normal { Some(r.take(np).into_iter().map(|x| x as f32).collect()) } else { None };
        let index = r.take(ni);
        meshes.push(bodies::Mesh { position, normal, index, faces });
    }
    put_body(bodies::body_from(&meshes, matrix.as_ref(), with_edges));
}

/// meshBody, from the scratch buffer: the triangle soup's numbers (nine a
/// triangle). The body goes out as body_from's does, with the triangles'
/// order in `wholes`.
#[no_mangle]
pub extern "C" fn mesh_body(count: usize) {
    let raw: Vec<f32> = unsafe { SCRATCH[..count].iter().map(|&x| x as f32).collect() };
    put_body(bodies::mesh_body(&raw));
}

/// A body drawn rounder (round.rs). The scratch buffer has five counts
/// (numbers in the triangles, whether there are colours, faces, numbers in the
/// edges, and edges), what is wanted (off, turn, least, free, most), the first
/// triangle of each face and piece of each edge, what each face is (nine
/// numbers, 0 first for unknown), and then, as single-precision numbers, the
/// triangles, normals, colours and edges. Gives 0 where the body is round
/// enough; otherwise the same four lists go to `floats`, the two lists of firsts
/// to `wholes`, and to `result` how many numbers the triangles and the edges
/// have, and what each curved face is.
#[no_mangle]
pub extern "C" fn rounder() -> u32 {
    let data = unsafe { &SCRATCH[..] };
    let mut r = Reader { data, at: 0 };
    let (corners, coloured, faces, edged, runs) = (r.count(), r.next() != 0.0, r.count(), r.count(), r.count());
    let want = round::Want { off: r.next(), turn: r.next(), least: r.next(), free: r.next(), most: r.count() };
    let whole = |list: Vec<f64>| list.into_iter().map(|x| x as u32).collect::<Vec<u32>>();
    let starts = whole(r.take(faces));
    let run_starts = whole(r.take(runs));
    let kinds = r.take(faces * 9);
    let singles = unsafe { std::slice::from_raw_parts(data[r.at..].as_ptr() as *const f32, (data.len() - r.at) * 2) };
    let mut at = 0;
    let mut take = |n: usize| {
        at += n;
        singles[at - n..at].to_vec()
    };
    let body = round::Drawn { triangles: take(corners), normals: take(corners), colours: take(if coloured { corners } else { 0 }), starts, edges: take(edged), runs: run_starts, kinds };
    let Some(mut made) = round::rounder(&body, &want) else { return 0 };
    unsafe {
        RESULT.clear();
        RESULT.extend([made.triangles.len() as f64, made.edges.len() as f64]);
        RESULT.append(&mut made.kinds);
        FLOATS.clear();
        for list in [&mut made.triangles, &mut made.normals, &mut made.colours, &mut made.edges] {
            FLOATS.append(list);
        }
        WHOLES.clear();
        WHOLES.append(&mut made.starts);
        WHOLES.append(&mut made.runs);
    }
    1
}
