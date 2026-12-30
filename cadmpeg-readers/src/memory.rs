//! Two things that WebAssembly has no quick one of by itself, and that reading a
//! file does millions of times: comparing bytes, and handing out small pieces of
//! memory. They take a third off the time some files take.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::UnsafeCell;

/// Eight bytes at a time, where the one that Rust brings goes byte by byte.
/// Names that start alike, as cadmpeg's nearly all do, are compared by it.
#[no_mangle]
unsafe extern "C" fn memcmp(a: *const u8, b: *const u8, n: usize) -> i32 {
    let mut k = 0;
    while k + 8 <= n {
        let x = a.add(k).cast::<u64>().read_unaligned();
        let y = b.add(k).cast::<u64>().read_unaligned();
        if x != y {
            return if x.swap_bytes() < y.swap_bytes() { -1 } else { 1 };
        }
        k += 8;
    }
    while k < n {
        let (x, y) = (*a.add(k), *b.add(k));
        if x != y {
            return i32::from(x) - i32::from(y);
        }
        k += 1;
    }
    0
}

#[no_mangle]
unsafe extern "C" fn bcmp(a: *const u8, b: *const u8, n: usize) -> i32 {
    memcmp(a, b, n)
}

/// Sizes up to `SMALL` go up by `STEP`, and what is given back of each is kept
/// for the next that asks for it. New ones are cut off a big piece.
const STEP: usize = 16;
const SMALL: usize = 1024;
const PIECE: usize = 1 << 18;

struct Pools(UnsafeCell<State>);
struct State {
    free: [*mut u8; SMALL / STEP + 1],
    at: *mut u8,
    left: usize,
}

// (The module has one thread.)
unsafe impl Sync for Pools {}

#[global_allocator]
static POOLS: Pools = Pools(UnsafeCell::new(State { free: [std::ptr::null_mut(); SMALL / STEP + 1], at: std::ptr::null_mut(), left: 0 }));

fn class(layout: Layout) -> Option<usize> {
    (layout.size() <= SMALL && layout.align() <= STEP).then(|| layout.size().div_ceil(STEP).max(1))
}

unsafe impl GlobalAlloc for Pools {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let Some(class) = class(layout) else { return System.alloc(layout) };
        let state = &mut *self.0.get();
        let first = state.free[class];
        if !first.is_null() {
            state.free[class] = first.cast::<*mut u8>().read();
            return first;
        }
        let size = class * STEP;
        if state.left < size {
            let piece = System.alloc(Layout::from_size_align_unchecked(PIECE, STEP));
            if piece.is_null() {
                return piece;
            }
            (state.at, state.left) = (piece, PIECE);
        }
        let new = state.at;
        (state.at, state.left) = (new.add(size), state.left - size);
        new
    }

    unsafe fn dealloc(&self, old: *mut u8, layout: Layout) {
        let Some(class) = class(layout) else { return System.dealloc(old, layout) };
        let state = &mut *self.0.get();
        old.cast::<*mut u8>().write(state.free[class]);
        state.free[class] = old;
    }

    unsafe fn realloc(&self, old: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        let wanted = Layout::from_size_align_unchecked(size, layout.align());
        match (class(layout), class(wanted)) {
            (None, None) => return System.realloc(old, layout, size),
            (Some(a), Some(b)) if a == b => return old,
            _ => {}
        }
        let new = self.alloc(wanted);
        if !new.is_null() {
            std::ptr::copy_nonoverlapping(old, new, layout.size().min(size));
            self.dealloc(old, layout);
        }
        new
    }
}
