//! SolidWorks parts' Parasolid history (the unc-parasolid crate).

use crate::buffers::*;
use unc_parasolid as ps;

struct PsFile {
    states: Vec<ps::State>,
    names: ps::Names,
    /// For a file of its own, what is in it.
    contents: Option<ps::file::Contents>,
}

static mut PS_FILES: Vec<Option<Box<PsFile>>> = Vec::new();

/// Reads the partition and deltas transmits and the base schema's text in
/// `bytes`, in that order, of the lengths given (no deltas: 0). A handle
/// with `result` holding the states' feature names as raw values (for
/// each state how many lists, then each list's length and values), or -1
/// with the reason in `text`.
#[no_mangle]
pub extern "C" fn ps_open(partition: usize, deltas: usize, schema: usize) -> i32 {
    unsafe {
        let bytes = std::mem::take(&mut BYTES);
        TEXT = Vec::new();
        let mut names = ps::new_names();
        let text = String::from_utf8_lossy(&bytes[partition + deltas..partition + deltas + schema]).into_owned();
        let base = ps::schema(&text, &mut names);
        let read = ps::read_history(&bytes[..partition], if deltas > 0 { Some(&bytes[partition..partition + deltas]) } else { None }, &base, &mut names);
        match read {
            Err(e) => {
                TEXT = e.0.as_bytes().to_vec();
                -1
            }
            Ok(states) => {
                RESULT = vec![states.len() as f64];
                for state in &states {
                    let lists = ps::unicode_values(&state.nodes, &mut names);
                    RESULT.push(lists.len() as f64);
                    for list in lists {
                        RESULT.push(list.len() as f64);
                        RESULT.extend_from_slice(&list);
                    }
                }
                PS_FILES.push(Some(Box::new(PsFile { states, names, contents: None })));
                (PS_FILES.len() - 1) as i32
            }
        }
    }
}

/// Reads a Parasolid file (what follows its header) and the schema's text in
/// `bytes`, in that order. A handle with what is in it in `result` (as
/// file.rs's numbers() says), or -1 with the reason in `text`. ps_bodies and
/// ps_shape take it too, as a history of one state.
#[no_mangle]
pub extern "C" fn xt_open(length: usize, schema: usize) -> i32 {
    unsafe {
        let bytes = std::mem::take(&mut BYTES);
        TEXT = Vec::new();
        let mut names = ps::new_names();
        let text = String::from_utf8_lossy(&bytes[length..length + schema]).into_owned();
        let base = ps::schema(&text, &mut names);
        match ps::read_transmit(&bytes[..length], &base, &mut names) {
            Err(e) => {
                TEXT = e.0.as_bytes().to_vec();
                -1
            }
            Ok(nodes) => {
                let contents = ps::file::contents(&nodes, &mut names);
                RESULT = contents.numbers(&nodes, &mut names);
                RESULT.push(ps::file::meshes(&nodes, &mut names) as f64);
                PS_FILES.push(Some(Box::new(PsFile { states: vec![ps::State { nodes }], names, contents: Some(contents) })));
                (PS_FILES.len() - 1) as i32
            }
        }
    }
}

/// One of its bodies, meshed, or as many of its faces as there are in `count`
/// from `from` on (none for all of it): 1, or 0 for none. `result` has the counts of
/// triangle floats, normal floats, edge floats and faces, and how many faces
/// were approximated, then what file.rs's body() says of its edges and faces.
/// The triangles, normals and edges are in `floats` and the face starts in
/// `wholes`.
#[no_mangle]
pub extern "C" fn xt_body(handle: usize, k: usize, from: usize, count: usize) -> i32 {
    unsafe {
        let Some(file) = PS_FILES.get_mut(handle).and_then(|f| f.as_mut()) else { return 0 };
        let PsFile { states, names, contents: Some(contents) } = &mut **file else { return 0 };
        let mut edges = Vec::new();
        let mut rest = Vec::new();
        let piece = (count > 0).then(|| from..from.saturating_add(count));
        let Some(b) = contents.body(&states[0].nodes, names, k, piece, &mut edges, &mut rest) else { return 0 };
        RESULT = vec![b.mesh.triangles.len() as f64, b.mesh.normals.len() as f64, edges.len() as f64, b.face_nodes.len() as f64, b.mesh.approximate as f64];
        RESULT.extend(rest);
        FLOATS = b.mesh.triangles;
        FLOATS.extend_from_slice(&b.mesh.normals);
        FLOATS.extend_from_slice(&edges);
        WHOLES = b.mesh.face_starts;
        1
    }
}

#[no_mangle]
pub extern "C" fn ps_close(handle: usize) {
    unsafe {
        if handle < PS_FILES.len() {
            PS_FILES[handle] = None;
        }
    }
}

/// One state's bodies, meshed: how many (or -1 with the reason in `text`),
/// with `result` holding for each body its body node, its counts of
/// triangle floats, normal floats and face starts, how many faces were
/// approximated, and its faces' nodes (count, then each); the triangles
/// and normals in `floats` and the face starts in `wholes`, body by body.
#[no_mangle]
pub extern "C" fn ps_bodies(handle: usize, state: usize) -> i32 {
    unsafe {
        TEXT = Vec::new();
        let Some(file) = PS_FILES.get_mut(handle).and_then(|f| f.as_mut()) else {
            TEXT = b"no such file".to_vec();
            return -1;
        };
        let Some(s) = file.states.get(state) else {
            TEXT = b"no such state".to_vec();
            return -1;
        };
        match ps::mesh_bodies(&s.nodes, &mut file.names) {
            Err(e) => {
                TEXT = e.0.as_bytes().to_vec();
                -1
            }
            Ok(bodies) => {
                RESULT = Vec::new();
                FLOATS = Vec::new();
                WHOLES = Vec::new();
                for b in &bodies {
                    RESULT.extend_from_slice(&[b.body, b.mesh.triangles.len() as f64, b.mesh.normals.len() as f64, b.mesh.face_starts.len() as f64, b.mesh.approximate as f64, b.face_nodes.len() as f64]);
                    RESULT.extend_from_slice(&b.face_nodes);
                    FLOATS.extend_from_slice(&b.mesh.triangles);
                    FLOATS.extend_from_slice(&b.mesh.normals);
                    WHOLES.extend_from_slice(&b.mesh.face_starts);
                }
                bodies.len() as i32
            }
        }
    }
}

/// One of a state's bodies as its exact shape, in `result` (crates/parasolid's
/// shape.rs says how): 1, 0 for none, or -1 with the reason in `text`.
#[no_mangle]
pub extern "C" fn ps_shape(handle: usize, state: usize, body: usize) -> i32 {
    unsafe {
        TEXT = Vec::new();
        let Some(file) = PS_FILES.get_mut(handle).and_then(|f| f.as_mut()) else {
            TEXT = b"no such file".to_vec();
            return -1;
        };
        let Some(s) = file.states.get(state) else {
            TEXT = b"no such state".to_vec();
            return -1;
        };
        match ps::shape::body_shape(&s.nodes, &mut file.names, body) {
            Err(e) => {
                TEXT = e.0.as_bytes().to_vec();
                -1
            }
            Ok(None) => 0,
            Ok(Some(shape)) => {
                RESULT = shape;
                1
            }
        }
    }
}
