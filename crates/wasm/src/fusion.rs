//! Fusion's exact geometry (the unc-fusion crate).

use crate::buffers::*;

static mut SABS: Vec<Option<Box<unc_fusion::Sab>>> = Vec::new();

/// Reads the file in `bytes`: a handle, or -1 when it isn't an ASM binary
/// file.
#[no_mangle]
pub extern "C" fn sab_open() -> i32 {
    unsafe {
        let sab = unc_fusion::read(&BYTES);
        BYTES = Vec::new();
        match sab {
            None => -1,
            Some(sab) => {
                SABS.push(Some(Box::new(sab)));
                (SABS.len() - 1) as i32
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn sab_close(handle: usize) {
    unsafe {
        if handle < SABS.len() {
            SABS[handle] = None;
        }
    }
}

/// The history's state numbers, in `result`: how many, or -1 with no
/// history.
#[no_mangle]
pub extern "C" fn sab_states(handle: usize) -> i32 {
    unsafe {
        let Some(sab) = SABS.get(handle).and_then(|s| s.as_ref()) else { return -1 };
        match sab.states() {
            None => -1,
            Some(list) => {
                RESULT = list.to_vec();
                list.len() as i32
            }
        }
    }
}

/// The design's bodies (`state` 0) or the model's at state `number`
/// (`state` 1), laid out as src/kernels/fusion.js reads them: 1, or 0
/// where the file's records don't make sense.
#[no_mangle]
pub extern "C" fn sab_bodies(handle: usize, state: u32, number: f64) -> i32 {
    unsafe {
        let Some(sab) = SABS.get_mut(handle).and_then(|s| s.as_mut()) else { return 0 };
        give(sab.bodies(if state != 0 { Some(number) } else { None }).ok())
    }
}

/// Finds the design's bodies without meshing them. In `result`, in 32 bits
/// each, what stands for all they are made from but the numbers the file knows
/// them by, and then how many there are and those numbers (NaN for none): 1, or
/// 0 where the file's records don't make sense.
#[no_mangle]
pub extern "C" fn sab_alike(handle: usize) -> i32 {
    unsafe {
        let Some(sab) = sab(handle) else { return 0 };
        if sab.walk(None, false).is_err() {
            return 0;
        }
        RESULT = sab.likeness().iter().flat_map(|x| [(x >> 32) as f64, (x & 0xffff_ffff) as f64]).collect();
        let numbers = sab.numbers();
        RESULT.push(numbers.len() as f64);
        RESULT.extend(numbers);
        1
    }
}

/// One body's exact shape, `k` of those sab_bodies gives, as numbers in
/// `result` (crates/fusion/src/shape.rs says which): 1, or 0 where it has none
/// or the file's records don't make sense.
#[no_mangle]
pub extern "C" fn sab_shape(handle: usize, state: u32, number: f64, k: usize) -> i32 {
    unsafe {
        RESULT = sab(handle).and_then(|sab| sab.shape(if state != 0 { Some(number) } else { None }, k).ok().flatten()).unwrap_or_default();
        !RESULT.is_empty() as i32
    }
}

/// Starts on the model at state `number`: about how much work its faces are
/// to mesh, or -1 where the file's records don't make sense. The calls below
/// mesh them a few at a time, here or in other workers, and sab_finish gives
/// the bodies. With `spare` only the faces are wanted, for later.
#[no_mangle]
pub extern "C" fn sab_walk(handle: usize, number: f64, spare: i32) -> f64 {
    unsafe {
        let Some(sab) = sab(handle) else { return -1.0 };
        sab.walk(Some(number), spare != 0).map_or(-1.0, |_| sab.left() as f64)
    }
}

/// Meshes up to `count` faces: whether that was all but those lent.
#[no_mangle]
pub extern "C" fn sab_mesh(handle: usize, count: usize) -> i32 {
    unsafe {
        let Some(sab) = sab(handle) else { return 1 };
        (0..count).any(|_| !sab.mesh_one()) as i32
    }
}

/// Writes about `weight` of work into `text` for another module's
/// faces_mesh: how many faces, with the first one's number and the work left
/// in `result`.
#[no_mangle]
pub extern "C" fn sab_lend(handle: usize, weight: usize) -> i32 {
    unsafe {
        let Some(sab) = sab(handle) else { return 0 };
        TEXT = Vec::new();
        let (first, count) = sab.lend(weight, &mut TEXT);
        RESULT = vec![first as f64, sab.left() as f64];
        count as i32
    }
}

/// Takes faces lent back, meshed: faces_mesh's answer is in `bytes`. With no
/// bytes they are meshed here.
#[no_mangle]
pub extern "C" fn sab_take(handle: usize, first: usize, count: usize) {
    unsafe {
        let answer = std::mem::take(&mut BYTES);
        if let Some(sab) = sab(handle) {
            sab.take(first, count, &answer);
        }
    }
}

/// The state's bodies, once all its faces are meshed, as sab_bodies gives
/// them.
#[no_mangle]
pub extern "C" fn sab_finish(handle: usize) -> i32 {
    unsafe { give(sab(handle).and_then(|sab| sab.finish().ok())) }
}

/// Leaves the state part-way. The faces meshed so far are kept.
#[no_mangle]
pub extern "C" fn sab_leave(handle: usize) {
    unsafe {
        if let Some(sab) = sab(handle) {
            sab.leave();
        }
    }
}

/// Meshes the faces in `bytes` (sab_lend's), the answer in `text`.
#[no_mangle]
pub extern "C" fn faces_mesh() {
    unsafe {
        TEXT = Vec::new();
        TEXT = unc_fusion::mesh_apart(&std::mem::take(&mut BYTES));
    }
}

unsafe fn sab(handle: usize) -> Option<&'static mut unc_fusion::Sab> {
    unsafe { SABS.get_mut(handle).and_then(|s| s.as_deref_mut()) }
}

fn give(bodies: Option<Vec<Option<unc_fusion::Body>>>) -> i32 {
    unsafe {
        let Some(bodies) = bodies else { return 0 };
        RESULT = vec![bodies.len() as f64];
        FLOATS = Vec::new();
        FLOATS.reserve_exact(bodies.iter().flatten().map(|b| b.triangles.len() + b.normals.len() + b.edges.len()).sum());
        WHOLES = Vec::new();
        TEXT = Vec::new();
        for body in bodies {
            // (Each is let go of once it is written out.)
            let Some(b) = body else {
                RESULT.push(0.0);
                continue;
            };
            RESULT.extend_from_slice(&[
                1.0,
                b.finished,
                b.faces as f64,
                b.triangles.len() as f64,
                b.normals.len() as f64,
                b.face_starts.len() as f64,
                b.edges.len() as f64,
                b.edge_starts.len() as f64,
            ]);
            FLOATS.extend_from_slice(&b.triangles);
            FLOATS.extend_from_slice(&b.normals);
            FLOATS.extend_from_slice(&b.edges);
            WHOLES.extend_from_slice(&b.face_starts);
            WHOLES.extend_from_slice(&b.edge_starts);
            for s in &b.surfaces {
                RESULT.extend(unc_fusion::numbers_of(s));
            }
            for m in &b.materials {
                match m {
                    None => RESULT.push(-1.0),
                    Some(text) => {
                        RESULT.push(TEXT.len() as f64);
                        TEXT.extend_from_slice(text);
                    }
                }
            }
        }
        1
    }
}
