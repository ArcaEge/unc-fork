//! cadmpeg's writers, as the few functions that src/kernels/cadmpeg.js calls.
//! It is built several times, each with some of cadmpeg's formats, so that a page
//! only fetches what it needs. (What reads files is in ../cadmpeg-readers/, made
//! of a newer cadmpeg.)

mod formats;
mod glue;
#[cfg(any(feature = "fcstd", feature = "rhino"))]
mod images;
#[cfg(any(feature = "fcstd", feature = "rhino"))]
mod seam;
mod solid;
mod write;

use glue::{give, text, Out};

/// Writes bodies to a file of a format: `about` is solid.rs's `About` as JSON,
/// the numbers are solids.js's, and `now` is the time in seconds since
/// 1970. Gives the file, and what it couldn't hold.
///
/// # Safety
/// All three places came from `alloc`, with those lengths.
#[no_mangle]
pub unsafe extern "C" fn write(format: *mut u8, format_length: usize, about: *mut u8, about_length: usize, numbers: *mut u8, count: usize, now: f64) -> u32 {
    #[cfg(feature = "iges")]
    cadmpeg_codec_iges::NOW.store(now as u64, std::sync::atomic::Ordering::Relaxed);
    let numbers = std::slice::from_raw_parts(numbers.cast::<f64>(), count);
    let made = write::file(&text(format, format_length), &text(about, about_length), numbers, now as u64);
    give(made.map(|(file, losses)| vec![Out::Bytes(file), Out::Bytes(losses.into_bytes())]))
}
