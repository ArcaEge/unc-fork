// Loads unc's WebAssembly module, built from Rust (crates/), and looks after
// the memory it shares with JavaScript. `ready()` loads it once; everything
// in this folder works straight away after that.

let e = null;
let loading = null;
let compiled = null;

// The module takes its trigonometry from here, so its numbers match the page's
// to the last digit.
const env = { cos: Math.cos, sin: Math.sin, atan2: Math.atan2, asin: Math.asin, acos: Math.acos, atan: Math.atan };
const PAGE = 1 << 16;

// Its functions, with those that say where something is in its memory giving that
// as it is: past 2 GB, an address comes out of WebAssembly as a negative number.
const PLACES = ['bytes', 'result', 'floats', 'wholes', 'text'];
const reachable = (exports) => ({ ...exports, ...Object.fromEntries(PLACES.map((name) => [name, (...given) => exports[name](...given) >>> 0])) });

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
        const { module, instance } = await WebAssembly.instantiate(await wasmBytes(new URL('./unc.wasm', import.meta.url)), { env });
        [compiled, e] = [module, reachable(instance.exports)];
    })();
    // A failed load is tried again next time.
    loading.catch(() => { loading = null; });
    return loading;
}

// What makes another worker's module the same as this one, with all it has read,
// and what does that there. (Between calls, all that it knows is in its memory.)
export const moduleShared = () => ({ module: compiled, memory: e.memory.buffer.slice(0) });
export function readyLike({ module, memory }) {
    [compiled, e] = [module, reachable(new WebAssembly.Instance(module, { env }).exports)];
    const lacks = Math.ceil((memory.byteLength - e.memory.buffer.byteLength) / PAGE);
    if (lacks > 0) e.memory.grow(lacks);
    new Uint8Array(e.memory.buffer).set(new Uint8Array(memory));
    loading = Promise.resolve();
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
