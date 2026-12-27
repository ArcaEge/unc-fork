//! The functions of a module that reads files.

use std::cell::RefCell;

use crate::read::{self, Beside, Model};
use crate::{give, taken, text, Out};

thread_local! {
    static BESIDE: RefCell<Beside> = RefCell::default();
    static MODEL: RefCell<Option<Model>> = const { RefCell::new(None) };
}

/// Takes a file that lies beside the one to be opened.
///
/// # Safety
/// Both places came from `alloc`, with those lengths.
#[no_mangle]
pub unsafe extern "C" fn beside(name: *mut u8, name_length: usize, at: *mut u8, length: usize) -> u32 {
    let name = read::name_of(&text(name, name_length)).to_lowercase();
    BESIDE.with_borrow_mut(|beside| beside.files.insert(name, taken(at, length)));
    give(Ok(Vec::new()))
}

/// Opens a file of a format, by cadmpeg's name for it. Gives what it holds, as
/// JSON, with the names of the files it lacks.
///
/// # Safety
/// Both places came from `alloc`, with those lengths.
#[no_mangle]
pub unsafe extern "C" fn open(at: *mut u8, length: usize, format: *mut u8, format_length: usize) -> u32 {
    let bytes = std::slice::from_raw_parts(at, length);
    let format = text(format, format_length);
    MODEL.with_borrow_mut(|model| *model = None);
    let beside = BESIDE.take();
    let read = read::open(bytes, &format, &beside);
    let wanted = beside.wanted.take();
    give(read.map(|(ir, about)| {
        let (model, mut contents) = Model::new(ir);
        MODEL.with_borrow_mut(|place| *place = Some(model));
        contents["about"] = about;
        contents["wanted"] = wanted.into();
        vec![Out::Bytes(contents.to_string().into_bytes())]
    }))
}

fn of_model(what: impl FnOnce(&Model) -> Option<Vec<Out>>) -> u32 {
    give(MODEL.with_borrow(|model| model.as_ref().and_then(what)).ok_or_else(|| "there is none".into()))
}

/// Something of the open file's to draw, by its number.
#[no_mangle]
pub extern "C" fn mesh(k: usize) -> u32 {
    of_model(|model| {
        let mut mesh = model.mesh(k)?;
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
        ])
    })
}

/// A body's exact shape, as the numbers that kernel-shape.js takes.
#[no_mangle]
pub extern "C" fn shape(k: usize) -> u32 {
    of_model(|model| Some(vec![Out::F64(model.shape(k)?)]))
}

/// The picture saved in the open file.
#[no_mangle]
pub extern "C" fn picture() -> u32 {
    of_model(|model| Some(vec![Out::Bytes(model.picture()?)]))
}
