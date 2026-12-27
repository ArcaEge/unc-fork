// Loads unc's WebAssembly module, built from Rust (crates/), and looks after
// the memory it shares with JavaScript. `ready()` loads it once; everything
// in this folder works straight away after that.

let e = null;
let loading = null;

// A module's bytes, from beside this file.
export async function wasmBytes(url) {
    if (url.protocol === 'file:') {
        // Node, which can't fetch a file.
        const fs = 'node:fs/promises';
        return (await import(/* @vite-ignore */ /* webpackIgnore: true */ fs)).readFile(url);
    }
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(`the geometry module couldn't be fetched (${response.status})`);
    return response.arrayBuffer();
}

export function ready() {
    loading ||= (async () => {
        // The module takes its trigonometry from here, so its numbers match
        // the page's to the last digit.
        const env = { cos: Math.cos, sin: Math.sin, atan2: Math.atan2, asin: Math.asin, acos: Math.acos, atan: Math.atan };
        const { instance } = await WebAssembly.instantiate(await wasmBytes(new URL('./unc.wasm', import.meta.url)), { env });
        e = instance.exports;
    })();
    // A failed load is tried again next time.
    loading.catch(() => { loading = null; });
    return loading;
}

export function exportsOf() {
    if (!e) throw new Error("unc's geometry module isn't loaded: wait for ready() first");
    return e;
}

// How much memory the module has here, in bytes. It never gets less.
export const memorySize = () => e?.memory.buffer.byteLength || 0;

// The module's memory as numbers. It moves when it grows, so the view is
// asked for again after every call that may have grown it.
let view = null;
export function heap() {
    if (!view || view.buffer !== e.memory.buffer) view = new Float64Array(e.memory.buffer);
    return view;
}

// Where the 16 numbers of short results are.
export const outAt = () => e.out() >>> 3;

// Copies numbers into the module's scratch buffer.
export function write(numbers) {
    const at = e.scratch(numbers.length) >>> 3;
    heap().set(numbers, at);
}

// The reason the module left in `text` for a call that failed.
export function textOf() {
    return new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.text(), e.text_len()));
}
