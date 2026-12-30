//! cadmpeg's readers, as the few functions that src/kernels/cadmpeg.js calls.
//! It is built several times, each with some of cadmpeg's formats, so that a page
//! only fetches what it needs.

mod formats;
#[path = "../../cadmpeg/src/glue.rs"]
mod glue;
#[cfg(target_family = "wasm")]
mod memory;
mod mend;
pub mod read;
mod reading;
mod shape;

use glue::{give, taken, text, Out};
