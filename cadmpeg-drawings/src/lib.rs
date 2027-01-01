//! cadmpeg's readers of drawings, as the few functions that
//! src/kernels/cadmpeg.js calls. What a drawing has is mostly lines, and they
//! are given layer by layer, as a page shows them (`lines.rs`).

#[path = "../../cadmpeg-readers/src/formats.rs"]
mod formats;
#[path = "../../cadmpeg/src/glue.rs"]
mod glue;
mod lines;
#[cfg(target_family = "wasm")]
#[path = "../../cadmpeg-readers/src/memory.rs"]
mod memory;
#[path = "../../cadmpeg-readers/src/mend.rs"]
mod mend;
#[path = "../../cadmpeg-readers/src/read.rs"]
pub mod read;
#[path = "../../cadmpeg-readers/src/shape.rs"]
mod shape;

use std::cell::RefCell;

use glue::{give, text, Out};
use read::{Beside, Model, Piece};

thread_local! {
    static MODEL: RefCell<Option<Model>> = const { RefCell::new(None) };
}

/// Opens a drawing of a format, by cadmpeg's name for it. Gives what it holds,
/// as JSON, and then each layer's lines and where each of them starts.
///
/// # Safety
/// Both places came from `alloc`, with those lengths.
#[no_mangle]
pub unsafe extern "C" fn drawing(at: *mut u8, length: usize, format: *mut u8, format_length: usize) -> u32 {
    let bytes = std::slice::from_raw_parts(at, length);
    let format = text(format, format_length);
    MODEL.with_borrow_mut(|model| *model = None);
    give(read::open(bytes, &format, &Beside { exact: true, ..Beside::default() }).map(|(ir, lost)| {
        let drawn = lines::of(&ir);
        let (model, contents) = Model::new(ir);
        MODEL.with_borrow_mut(|place| *place = Some(model));
        let about = serde_json::json!({
            "layers": drawn.layers.iter().map(|layer| serde_json::json!({ "name": layer.name, "color": layer.color(), "hidden": layer.hidden })).collect::<Vec<_>>(),
            // (Each body by its number among the model's, which are in the file's order.)
            "placed": drawn.placed.iter().map(|one| serde_json::json!({ "k": one.body, "layer": one.layer, "matrix": one.matrix })).collect::<Vec<_>>(),
            "bodies": contents["bodies"],
            "texts": drawn.texts,
            "picture": contents["picture"],
            "more": drawn.more,
            "lost": lost,
        });
        let mut out = vec![Out::Bytes(about.to_string().into_bytes())];
        for layer in drawn.layers {
            out.push(Out::F32(layer.lines));
            out.push(Out::U32(layer.starts));
        }
        out
    }))
}

fn of_model(what: impl FnOnce(&Model) -> Option<Vec<Out>>) -> u32 {
    give(MODEL.with_borrow(|model| model.as_ref().and_then(what)).ok_or_else(|| "there is none".into()))
}

/// A body of the open drawing's, as ../cadmpeg-readers/src/reading.rs gives it.
#[no_mangle]
pub extern "C" fn mesh(k: usize, from: usize, to: usize) -> u32 {
    of_model(|model| {
        let mut mesh = model.mesh(k, if to > from { Piece::Faces(from, to) } else { Piece::Own })?;
        mesh.finish();
        Some(vec![
            Out::F32(mesh.triangles),
            Out::F32(mesh.normals),
            Out::U32(mesh.face_starts),
            Out::F64(mesh.face_colors),
            Out::F64(mesh.face_surfaces),
            Out::F32(mesh.edges),
            Out::U32(mesh.edge_starts),
            Out::F32(mesh.colors),
            Out::Bytes(mesh.missing.join("\n").into_bytes()),
            Out::U32(mesh.edge_numbers),
        ])
    })
}

/// A body's exact shape, as the numbers that kernel-shape.js takes.
#[no_mangle]
pub extern "C" fn shape(k: usize) -> u32 {
    of_model(|model| Some(vec![Out::F64(model.shape(k)?)]))
}

/// The picture saved in the open drawing.
#[no_mangle]
pub extern "C" fn picture() -> u32 {
    of_model(|model| Some(vec![Out::Bytes(model.picture()?)]))
}
