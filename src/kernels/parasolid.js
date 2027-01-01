// Parasolid files and SolidWorks parts' Parasolid history (crates/parasolid).

import { localText } from '../core/local-text.js';
import { exportsOf, textOf } from './module.js';

// A SolidWorks part's Parasolid history (ps.rs): the partition and
// deltas transmits (deltas may be missing) and the base schema as
// text, a type a line. Its handle, for parasolidBodies until
// closeParasolid, and for each state the lists of values its
// UNICODE_VALUES nodes hold.
export function openParasolid(partition, deltas, schema) {
    const e = exportsOf();
    const text = new TextEncoder().encode(schema);
    const d = deltas || new Uint8Array(0);
    const at = e.bytes(partition.length + d.length + text.length);
    const into = new Uint8Array(e.memory.buffer, at, partition.length + d.length + text.length);
    into.set(partition, 0);
    into.set(d, partition.length);
    into.set(text, partition.length + d.length);
    const file = e.ps_open(partition.length, d.length, text.length);
    if (file < 0) throw new Error(textOf());
    const r = new Float64Array(e.memory.buffer, e.result(), e.result_len());
    let k = 0;
    const states = [];
    for (let s = r[k++]; s > 0; s--) {
        const lists = [];
        for (let n = r[k++]; n > 0; n--) {
            const length = r[k++];
            lists.push(Array.from(r.subarray(k, k + length)));
            k += length;
        }
        states.push(lists);
    }
    return { file, states };
}

export function closeParasolid(file) {
    const e = exportsOf();
    e.ps_close(file);
}

// One state's bodies, meshed: { body, triangles, normals, faceStarts, faceIds, approximate }.
export function parasolidBodies(file, state) {
    const e = exportsOf();
    const count = e.ps_bodies(file, state);
    if (count < 0) throw new Error(textOf());
    const buffer = e.memory.buffer;
    const r = new Float64Array(buffer, e.result(), e.result_len());
    const floatsAt = e.floats();
    const wholesAt = e.wholes();
    let k = 0;
    let f = 0;
    let w = 0;
    const out = [];
    for (let b = 0; b < count; b++) {
        const [body, triangles, normals, starts, approximate, faces] = r.subarray(k, k + 6);
        k += 6;
        const faceIds = Array.from(r.subarray(k, k + faces));
        k += faces;
        const t = new Float32Array(buffer, floatsAt + 4 * f, triangles).slice();
        f += triangles;
        const n = new Float32Array(buffer, floatsAt + 4 * f, normals).slice();
        f += normals;
        const faceStarts = new Uint32Array(buffer, wholesAt + 4 * w, starts).slice();
        w += starts;
        out.push({ body, triangles: t, normals: n, faceStarts, faceIds, approximate });
    }
    return out;
}

// The exact shape of one of a state's bodies, the `k`-th of those
// parasolidBodies gives, as numbers (crates/parasolid/src/shape.rs says which;
// export/kernel-shape.js reads them), or null.
export function parasolidShape(file, state, k) {
    const e = exportsOf();
    const found = e.ps_shape(file, state, k);
    if (found < 0) throw new Error(textOf());
    return found ? new Float64Array(e.memory.buffer, e.result(), e.result_len()).slice() : null;
}

const wide = (codes) => { let text = ''; for (const code of codes) text += String.fromCharCode(code); return text; };

// A Parasolid file, from after its header, and the schema as text. Gives its
// `file`, for transmitBody and parasolidShape (as state 0) until closeParasolid;
// its `bodies` as { faces, wires, name, density, clear }: how many faces and
// edges without one, the density in kg/m3 and how clear it is from 0 to 1,
// null where it doesn't say; its `assemblies` as { node, name }; the
// `instances` of those and of bodies, as { inside, of, name, matrix } (`of`
// being a node: a body's is its own `node`), in metres; and how many faces are
// `faceted`, a mesh rather than a surface.
export function openTransmit(bytes, schema) {
    const e = exportsOf();
    const text = new TextEncoder().encode(schema);
    const at = e.bytes(bytes.length + text.length);
    const into = new Uint8Array(e.memory.buffer, at, bytes.length + text.length);
    into.set(bytes, 0);
    into.set(text, bytes.length);
    const file = e.xt_open(bytes.length, text.length);
    if (file < 0) throw new Error(textOf());
    const r = new Float64Array(e.memory.buffer, e.result(), e.result_len());
    let k = 0;
    const next = () => r[k++];
    const many = (make) => Array.from({ length: next() }, make);
    const known = (value) => (value < 0 ? null : value);
    const name = () => {
        const [kind, length] = [next(), next()];
        const codes = r.subarray(k, (k += length));
        if (!kind) return null;
        return kind === 2 ? wide(codes) : localText(Uint8Array.from(codes));
    };
    const bodies = many(() => ({ node: next(), faces: next(), wires: next(), name: name(), density: known(next()), clear: known(next()) }));
    const assemblies = many(() => ({ node: next(), name: name() }));
    const instances = many(() => ({ node: next(), inside: next(), of: next(), name: name(), matrix: Array.from({ length: 16 }, next) }));
    return { file, bodies, assemblies, instances, faceted: next() };
}

const SURFACES = [
    () => null,
    (point, normal) => ({ kind: 'plane', point, normal }),
    (point, axis, radius) => ({ kind: 'cylinder', point, axis, radius }),
    (point, axis, angle) => ({ kind: 'cone', point, axis, angle }),
    (point, axis, radius) => ({ kind: 'sphere', point, radius }),
    (point, axis, major, minor) => ({ kind: 'torus', point, axis, major, minor }),
];

// The k-th body of a Parasolid file, meshed: { triangles, normals, faceStarts,
// edges, edgeStarts, edgeNodes, faceSurfaces, faceColors, approximate }. Or only
// `count` of its faces from `from` on, for joinedBody below.
export function transmitBody(file, k, { from, count } = { from: 0, count: 0 }) {
    const e = exportsOf();
    if (!e.xt_body(file, k, from, count)) throw new Error('no such body');
    const { buffer } = e.memory;
    const r = new Float64Array(buffer, e.result(), e.result_len());
    const [triangles, normals, edges, faces, approximate, runs] = r;
    const floats = (from, n) => new Float32Array(buffer, e.floats() + 4 * from, n).slice();
    const edgeStarts = new Uint32Array(runs);
    const edgeNodes = new Float64Array(runs);
    let segments = 0;
    for (let j = 0; j < runs; j++) {
        edgeNodes[j] = r[6 + 2 * j];
        edgeStarts[j] = segments;
        segments += r[7 + 2 * j] / 6;
    }
    const faceColors = [];
    const faceSurfaces = [];
    for (let j = 6 + 2 * runs; faceColors.length < faces; j += 12) {
        faceColors.push(r[j] < 0 ? null : Array.from(r.subarray(j, j + 3)));
        const n = r.subarray(j + 3, j + 12);
        faceSurfaces.push(SURFACES[n[0]](Array.from(n.subarray(1, 4)), Array.from(n.subarray(4, 7)), n[7], n[8]));
    }
    return {
        triangles: floats(0, triangles),
        normals: floats(triangles, normals),
        faceStarts: new Uint32Array(buffer, e.wholes(), faces).slice(),
        edges: floats(triangles + normals, edges),
        edgeStarts, edgeNodes, faceSurfaces, faceColors, approximate,
    };
}

// A body from its pieces, in the order of their faces, and without edgeNodes. An
// edge between faces of two is in both, and kept once.
export function joinedBody(pieces) {
    if (pieces.length === 1) {
        const { edgeNodes, ...body } = pieces[0];
        return body;
    }
    const met = new Set();
    const kept = [];
    for (const { edges, edgeStarts, edgeNodes } of pieces) {
        edgeNodes.forEach((node, j) => {
            if (met.has(node)) return;
            met.add(node);
            kept.push([node, edges.subarray(edgeStarts[j] * 6, j + 1 < edgeStarts.length ? edgeStarts[j + 1] * 6 : edges.length)]);
        });
    }
    const all = (Kind, lists) => {
        const out = new Kind(lists.reduce((sum, list) => sum + list.length, 0));
        let at = 0;
        for (const list of lists) {
            out.set(list, at);
            at += list.length;
        }
        return out;
    };
    const starts = (lists, size) => {
        let at = 0;
        return lists.map((list) => (at += list.length / size) - list.length / size);
    };
    const from = starts(pieces.map(({ triangles }) => triangles), 9);
    return {
        triangles: all(Float32Array, pieces.map(({ triangles }) => triangles)),
        normals: all(Float32Array, pieces.map(({ normals }) => normals)),
        faceStarts: all(Uint32Array, pieces.map(({ faceStarts, faceColors }, p) => faceStarts.subarray(0, faceColors.length).map((at) => at + from[p]))),
        edges: all(Float32Array, kept.map(([, lines]) => lines)),
        edgeStarts: Uint32Array.from(starts(kept.map(([, lines]) => lines), 6)),
        faceSurfaces: pieces.flatMap(({ faceSurfaces }) => faceSurfaces),
        faceColors: pieces.flatMap(({ faceColors }) => faceColors),
        approximate: pieces.reduce((sum, { approximate }) => sum + approximate, 0),
    };
}
