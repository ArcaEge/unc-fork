//! cadmpeg's readers and writers, as the few functions that
//! src/kernels/cadmpeg.js calls. A page hands bytes in through `alloc`, and
//! what a call gives is fetched with `out` and `out_length`.

//! It is built several times, each with some of cadmpeg's formats and either
//! `reads` or `writes`, so that a page only fetches what it needs.

mod formats;
#[cfg(all(feature = "writes", any(feature = "fcstd", feature = "rhino")))]
mod images;
#[cfg(all(feature = "writes", any(feature = "fcstd", feature = "rhino")))]
mod seam;
#[cfg(feature = "reads")]
mod read;
#[cfg(feature = "reads")]
mod reading;
#[cfg(feature = "reads")]
mod shape;
#[cfg(feature = "writes")]
mod solid;
#[cfg(feature = "writes")]
mod write;

use std::cell::RefCell;

#[cfg_attr(not(feature = "reads"), allow(dead_code))]
enum Out {
    Bytes(Vec<u8>),
    U32(Vec<u32>),
    F32(Vec<f32>),
    F64(Vec<f64>),
}

impl Out {
    fn place(&self) -> (*const u8, usize) {
        match self {
            Self::Bytes(list) => (list.as_ptr(), list.len()),
            Self::U32(list) => (list.as_ptr().cast(), list.len() * 4),
            Self::F32(list) => (list.as_ptr().cast(), list.len() * 4),
            Self::F64(list) => (list.as_ptr().cast(), list.len() * 8),
        }
    }
}

thread_local! {
    static GIVEN: RefCell<Vec<Out>> = const { RefCell::new(Vec::new()) };
    /// What went wrong when the module stopped, which it can't be asked with
    /// anything that was in use then.
    static STOPPED: RefCell<String> = const { RefCell::new(String::new()) };
}

/// What a call gives: 1 with its results, or 0 with why there are none.
fn give(made: Result<Vec<Out>, String>) -> u32 {
    let (ok, list) = match made {
        Ok(list) => (1, list),
        Err(why) => (0, vec![Out::Bytes(why.into_bytes())]),
    };
    GIVEN.with_borrow_mut(|given| *given = list);
    ok
}

/// # Safety
/// The page gives a place that `alloc` gave it, with as many things as that has.
unsafe fn taken<T>(at: *mut u8, count: usize) -> Vec<T> {
    if count == 0 {
        return Vec::new();
    }
    // (`alloc` gives whole eights, so it is as one of any of the types here.)
    std::slice::from_raw_parts(at.cast::<T>(), count).iter().map(|one| std::ptr::read(one)).collect()
}

unsafe fn text(at: *mut u8, length: usize) -> String {
    String::from_utf8_lossy(&taken::<u8>(at, length)).into_owned()
}

fn room(length: usize) -> std::alloc::Layout {
    std::alloc::Layout::from_size_align(length.max(1), 8).expect("a size that fits")
}

#[no_mangle]
pub extern "C" fn alloc(length: usize) -> *mut u8 {
    std::panic::set_hook(Box::new(|why| {
        let _ = STOPPED.try_with(|stopped| *stopped.borrow_mut() = why.to_string());
    }));
    unsafe { std::alloc::alloc(room(length)) }
}

/// # Safety
/// `at` came from `alloc` with that length.
#[no_mangle]
pub unsafe extern "C" fn release(at: *mut u8, length: usize) {
    std::alloc::dealloc(at, room(length));
}

#[no_mangle]
pub extern "C" fn out_count() -> usize {
    GIVEN.with_borrow(Vec::len)
}
#[no_mangle]
pub extern "C" fn out(k: usize) -> *const u8 {
    GIVEN.with_borrow(|given| given.get(k).map_or(std::ptr::null(), |one| one.place().0))
}
#[no_mangle]
pub extern "C" fn out_length(k: usize) -> usize {
    GIVEN.with_borrow(|given| given.get(k).map_or(0, |one| one.place().1))
}

/// Why the module stopped.
#[no_mangle]
pub extern "C" fn stopped() -> *const u8 {
    STOPPED.with_borrow(|why| why.as_ptr())
}
#[no_mangle]
pub extern "C" fn stopped_length() -> usize {
    STOPPED.with_borrow(String::len)
}

/// Writes bodies to a file of a format: `about` is solid.rs's `About` as JSON,
/// the numbers are solids.js's, and `now` is the time in seconds since
/// 1970. Gives the file, and what it couldn't hold.
///
/// # Safety
/// All three places came from `alloc`, with those lengths.
#[cfg(feature = "writes")]
#[no_mangle]
pub unsafe extern "C" fn write(format: *mut u8, format_length: usize, about: *mut u8, about_length: usize, numbers: *mut u8, count: usize, now: f64) -> u32 {
    #[cfg(feature = "iges")]
    cadmpeg_codec_iges::NOW.store(now as u64, std::sync::atomic::Ordering::Relaxed);
    let numbers = std::slice::from_raw_parts(numbers.cast::<f64>(), count);
    let made = write::file(&text(format, format_length), &text(about, about_length), numbers, now as u64);
    give(made.map(|(file, losses)| vec![Out::Bytes(file), Out::Bytes(losses.into_bytes())]))
}
