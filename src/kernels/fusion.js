// Fusion's exact geometry (crates/fusion).

import { exportsOf } from './module.js';

// A Fusion .smbh file (an ACIS SAB file), read and kept in the
// module: its handle, for sabStates and sabBodies, until closeSab.
export function openSab(bytes) {
    const e = exportsOf();
    const at = e.bytes(bytes.length);
    new Uint8Array(e.memory.buffer, at, bytes.length).set(bytes);
    const file = e.sab_open();
    if (file < 0) throw new Error('not an ASM binary file');
    return file;
}

export function closeSab(file) {
    const e = exportsOf();
    e.sab_close(file);
}

// The numbers of the file's history states, in order, or null with
// no history.
export function sabStates(file) {
    const e = exportsOf();
    const count = e.sab_states(file);
    if (count < 0) return null;
    return Array.from(new Float64Array(e.memory.buffer, e.result(), count));
}

// The design's bodies (number null) or the model's after history state
// `number`, as formats/fusion/brep.js's readBrepBodies gives them.
export function sabBodies(file, number) {
    const e = exportsOf();
    const state = number !== null && number !== undefined;
    if (!e.sab_bodies(file, state ? 1 : 0, state ? number : 0)) throw new Error("couldn't read the file's bodies");
    return bodiesFrom(e, state);
}

// What the design's bodies are made from, without meshing them: `alike`, which
// another file with the same ones has too, and `numbers`, those that the file
// knows them by. Null where they can't be read.
export function sabAlike(file) {
    const e = exportsOf();
    if (!e.sab_alike(file)) return null;
    const [a, b, c, d, count] = new Float64Array(e.memory.buffer, e.result(), 5);
    const numbers = Array.from(new Float64Array(e.memory.buffer, e.result() + 40, count));
    return { alike: [a, b, c, d].join(), numbers };
}

// sab_bodies' results: for each body 0 (none) or 1, which of the finished
// model's bodies it is (or, for the design's, the number it knows the body
// by), its face count and its arrays' lengths, then each
// face's surface (a kind and eight numbers) and material (where its id
// starts in the text, or -1). The arrays follow one another in `floats`
// (triangles, normals, edges) and `wholes` (face starts, edge starts).
const SURFACE_KINDS = [null, 'plane', 'cylinder', 'cone', 'sphere', 'torus', 'spline'];
function bodiesFrom(e, state) {
    const buffer = e.memory.buffer;
    const r = new Float64Array(buffer, e.result(), e.result_len());
    const floatsAt = e.floats();
    const wholesAt = e.wholes();
    const text = new Uint8Array(buffer, e.text());
    let at = 0;
    let f = 0;
    let w = 0;
    const floats = (n) => { const out = new Float32Array(buffer, floatsAt + 4 * f, n).slice(); f += n; return out; };
    const wholes = (n) => { const out = new Uint32Array(buffer, wholesAt + 4 * w, n).slice(); w += n; return out; };
    const bodies = [];
    const count = r[at++];
    for (let b = 0; b < count; b++) {
        if (!r[at++]) { bodies.push(null); continue; }
        const [finished, faces, triangles, normals, faceStarts, edges, edgeStarts] = r.subarray(at, at + 7);
        at += 7;
        const surfaces = [];
        for (let k = 0; k < faces; k++, at += 9) {
            const kind = SURFACE_KINDS[r[at]];
            const v = (j) => [r[at + j], r[at + j + 1], r[at + j + 2]];
            if (!kind) surfaces.push(null);
            else if (kind === 'plane') surfaces.push({ kind, point: v(1), normal: v(4) });
            else if (kind === 'cylinder') surfaces.push({ kind, point: v(1), axis: v(4), radius: r[at + 7] });
            else if (kind === 'cone') surfaces.push({ kind, point: v(1), axis: v(4), angle: r[at + 7] });
            else if (kind === 'sphere') surfaces.push({ kind, point: v(1), radius: r[at + 7] });
            else if (kind === 'torus') surfaces.push({ kind, point: v(1), axis: v(4), major: r[at + 7], minor: r[at + 8] });
            else surfaces.push({ kind });
        }
        const faceMaterials = [];
        for (let k = 0; k < faces; k++) {
            const from = r[at++];
            // A material's id is 36 characters (a UUID).
            faceMaterials.push(from < 0 ? null : String.fromCharCode(...text.subarray(from, from + 36)));
        }
        const body = {
            surfaces,
            triangles: floats(triangles),
            normals: floats(normals),
            faceStarts: wholes(faceStarts),
            edges: floats(edges),
            edgeStarts: wholes(edgeStarts),
            faces,
            faceMaterials,
        };
        if (state) body.finished = finished;
        else if (Number.isFinite(finished)) body.key = finished;
        bodies.push(body);
    }
    return bodies;
}

// The same, a little at a time, so that other workers can take a share of
// the faces and something more urgent can come between. walkSab starts on a
// state and says about how much work its faces are (0 for none to mesh).
// `spare` is for a state meshed in case it is asked for.
export function walkSab(file, number, spare = false) {
    const work = exportsOf().sab_walk(file, number, spare ? 1 : 0);
    if (work < 0) throw new Error("couldn't read the file's bodies");
    return work;
}

// Meshes a few faces: whether none are left but those lent.
export const meshSab = (file, count) => Boolean(exportsOf().sab_mesh(file, count));

// About `work` of the faces, for another worker's meshFaces: { first, count,
// bytes } and the work then `left`, or null when none are.
export function lendSab(file, work) {
    const e = exportsOf();
    const count = e.sab_lend(file, work);
    if (!count) return null;
    const [first, left] = new Float64Array(e.memory.buffer, e.result(), 2);
    return { first, count, left, bytes: new Uint8Array(e.memory.buffer, e.text(), e.text_len()).slice() };
}

// Takes lent faces back: meshFaces' answer, or null to mesh them here.
export function takeSab(file, { first, count }, answer) {
    const e = exportsOf();
    const at = e.bytes(answer?.length || 0);
    if (answer) new Uint8Array(e.memory.buffer, at, answer.length).set(answer);
    e.sab_take(file, first, count);
}

// The state's bodies, once every face is meshed, as sabBodies gives them.
export function finishSab(file) {
    const e = exportsOf();
    if (!e.sab_finish(file)) throw new Error("couldn't read the file's bodies");
    return bodiesFrom(e, true);
}

export const leaveSab = (file) => exportsOf().sab_leave(file);

export function meshFaces(bytes) {
    const e = exportsOf();
    const at = e.bytes(bytes.length);
    new Uint8Array(e.memory.buffer, at, bytes.length).set(bytes);
    e.faces_mesh();
    return new Uint8Array(e.memory.buffer, e.text(), e.text_len()).slice();
}

// One body's exact shape, the `k`-th of those sabBodies gives, as numbers
// (crates/fusion/src/shape.rs says which; export/kernel-shape.js reads them),
// or null.
export function sabShape(file, number, k) {
    const e = exportsOf();
    const state = number !== null && number !== undefined;
    if (!e.sab_shape(file, state ? 1 : 0, state ? number : 0, k)) return null;
    return new Float64Array(e.memory.buffer, e.result(), e.result_len()).slice();
}
