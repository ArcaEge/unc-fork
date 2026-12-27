// Loads cadmpeg (https://github.com/cadmpeg/cadmpeg), which reads and writes
// many CAD programs' files, as the WebAssembly modules that cadmpeg/ makes of
// it (cadmpeg-modules.js). Each is larger than unc's own, so it is only fetched
// for a file or an export that needs it.

import { MODULES } from './cadmpeg-modules.js';
import { wasmBytes } from './module.js';

const compiled = new Map();

// (Some servers have a browser unpack a file with that ending by itself.)
async function unpacked(bytes) {
    const [a, b] = new Uint8Array(bytes);
    if (a !== 0x1f || b !== 0x8b) return bytes;
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

const text = new TextDecoder();
const SURFACES = [
    () => null,
    (point, normal) => ({ kind: 'plane', point, normal }),
    (point, axis, radius) => ({ kind: 'cylinder', point, axis, radius }),
    (point, axis, angle) => ({ kind: 'cone', point, axis, angle }),
    (point, axis, radius) => ({ kind: 'sphere', point, radius }),
    (point, axis, major, minor) => ({ kind: 'torus', point, axis, major, minor }),
];

// The module of that name, with what it is asked for: `write`, or the others.
// Each has memory of its own, which it keeps until nothing holds on to it, and
// one open file.
export async function cadmpeg(name) {
    if (!compiled.has(name)) {
        compiled.set(name, wasmBytes(MODULES[name].url()).then(unpacked).then((bytes) => WebAssembly.compile(bytes)));
        // A failed load is tried again next time.
        compiled.get(name).catch(() => compiled.delete(name));
    }
    const e = new WebAssembly.Instance(await compiled.get(name), {}).exports;
    const memory = (at, length) => new Uint8Array(e.memory.buffer, at >>> 0, length);

    // Puts text, bytes or numbers in the module's memory: where, how many bytes,
    // and how many of them.
    const hand = (value) => {
        const list = typeof value === 'string' ? new TextEncoder().encode(value) : value;
        const at = e.alloc(list.byteLength);
        if (!at) throw new Error('it needs more memory than there is');
        memory(at, list.byteLength).set(new Uint8Array(list.buffer, list.byteOffset, list.byteLength));
        return [at, list.byteLength, list.length];
    };
    // Calls it with those or numbers, and gives the lists of bytes it gave.
    const call = (what, ...given) => {
        let ok;
        try {
            const places = [];
            const list = given.flatMap((value) => {
                if (typeof value === 'number') return [value];
                const [at, size, count] = hand(value);
                places.push([at, size]);
                return [at, count];
            });
            ok = e[what](...list);
            for (const place of places) e.release(...place);
        } catch (error) {
            throw new Error(text.decode(memory(e.stopped(), e.stopped_length())) || error.message);
        }
        const out = Array.from({ length: e.out_count() }, (_, k) => memory(e.out(k), e.out_length(k)).slice());
        if (!ok) throw new Error(text.decode(out[0]));
        return out;
    };
    const maybe = (...given) => { try { return call(...given)[0]; } catch { return null; } };

    return {
        // Writes a design to a file. `target` is cadmpeg's name for the format,
        // `about` and `numbers` are what cadmpeg/src/solid.rs takes. Gives
        // { file, losses }, the losses as { severity, message, body }: what the
        // format can't hold, and whose it is, or null.
        write(target, about, numbers) {
            const [file, losses] = call('write', target, JSON.stringify(about), numbers, Math.floor(Date.now() / 1000));
            return { file, losses: JSON.parse(text.decode(losses)) };
        },
        // Opens a file of one of some formats, cadmpeg's names for them with
        // commas between, with those beside it that it asked for before, as
        // { name, bytes }. Gives what cadmpeg/src/read.rs says it holds.
        open(bytes, formats, beside = []) {
            for (const one of beside) call('beside', one.name, one.bytes);
            return JSON.parse(text.decode(call('open', bytes, formats)[0]));
        },
        // The k-th thing to draw of the open file.
        drawn: (k) => drawnFrom(call('mesh', k)),
        // Its exact shape, as export/kernel-shape.js takes it, or null.
        shape(k) {
            const bytes = maybe('shape', k);
            return bytes && new Float64Array(bytes.buffer);
        },
        // The picture that the open file has of itself, or null.
        picture: () => maybe('picture'),
    };
}

// { triangles, normals, faceStarts, faceColors, faceSurfaces, edges, edgeStarts,
// colors, missing }, `colors` being null or one for each corner, and `missing`
// why it lacks each face that it does.
function drawnFrom([triangles, normals, faceStarts, colours, surfaces, edges, edgeStarts, corners, missing]) {
    const floats = (bytes) => new Float32Array(bytes.buffer);
    const wholes = (bytes) => new Uint32Array(bytes.buffer);
    const [rgb, known] = [new Float64Array(colours.buffer), new Float64Array(surfaces.buffer)];
    const faces = wholes(faceStarts).length;
    return {
        triangles: floats(triangles),
        normals: floats(normals),
        faceStarts: wholes(faceStarts),
        faceColors: Array.from({ length: faces }, (_, f) => (rgb[f * 3] < 0 ? null : Array.from(rgb.subarray(f * 3, f * 3 + 3)))),
        faceSurfaces: Array.from({ length: faces }, (_, f) => {
            const n = Array.from(known.subarray(f * 9, f * 9 + 9));
            return SURFACES[n[0]](n.slice(1, 4), n.slice(4, 7), n[7], n[8]);
        }),
        edges: floats(edges),
        edgeStarts: wholes(edgeStarts),
        colors: corners.length ? floats(corners) : null,
        missing: text.decode(missing).split('\n').filter(Boolean),
    };
}
