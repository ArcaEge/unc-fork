// The tree that says what a JT file holds: assemblies and parts, where each is,
// what colour, and which segment has its shape.

import { elementsOf } from './segments.js';

const USUAL = '2ac811d19b6b0080c7bb5997';
const PART = '38fb11d1a506006097bdc6e1';
const NODES = {
    [`10dd1035${USUAL}`]: 'node',
    [`10dd101b${USUAL}`]: 'group',
    [`10dd103e${USUAL}`]: 'partition',
    [`10dd102a${USUAL}`]: 'instance',
    [`ce357244${PART}`]: 'part',
    [`ce357245${PART}`]: 'assembly',
    [`10dd102c${USUAL}`]: 'levels',
    [`10dd104c${USUAL}`]: 'levels',
    [`10dd10f3${USUAL}`]: 'switch',
    [`10dd1059${USUAL}`]: 'shape',
    [`10dd107f${USUAL}`]: 'shape',
    [`10dd1077${USUAL}`]: 'shape',
    [`10dd1046${USUAL}`]: 'shape',
    [`10dd1048${USUAL}`]: 'shape',
    '98134716001008181998080009835d5a': 'shape',
    e40373c11ad911d39daf00a0c9c7ddc2: 'shape',
};
const TRANSFORM = `10dd1083${USUAL}`;
const MATERIAL = `10dd1030${USUAL}`;
const TEXT = `10dd106e${USUAL}`;
const LATE = 'e0b05be5fbbd11d1a3a700aa00d10954';

// { nodes, attributes, root } by their numbers. A node has `name`, `units` and
// `late` (the segments with its shape and the like) from its properties.
export function sceneIn(cursor) {
    const nodes = new Map();
    const attributes = new Map();
    let root = null;
    for (const { type, id, body } of elementsOf(cursor)) {
        // (One that can't be read is one that isn't there.)
        try {
            if (NODES[type]) {
                nodes.set(id, { id, kind: NODES[type], ...nodeIn(body, NODES[type]), name: '', units: null, late: [] });
                root ??= id;
            } else if (type === TRANSFORM) attributes.set(id, { ...attributeIn(body), matrix: matrixIn(body) });
            else if (type === MATERIAL) attributes.set(id, { ...attributeIn(body), colour: colourIn(body) });
        } catch { /* */ }
    }
    const atoms = new Map();
    for (const { type, id, body } of elementsOf(cursor)) {
        try {
            if (type !== TEXT && type !== LATE) continue;
            if (body.major > 8) body.version();
            body.skip(4);
            if (body.major > 8) body.version();
            atoms.set(id, type === TEXT ? { text: body.text() } : { segment: body.guid(), type: body.i32() });
        } catch { /* */ }
    }
    try { give(cursor, nodes, atoms); } catch { /* */ }
    return { nodes, attributes, root };
}

function nodeIn(cursor, kind) {
    const newer = cursor.major > 8;
    if (newer) cursor.version();
    const hidden = (cursor.u32() & 1) === 1;
    const attributes = cursor.i32s();
    const node = { hidden, attributes, children: [] };
    if (!['group', 'partition', 'instance', 'part', 'assembly', 'levels', 'switch'].includes(kind)) return node;
    if (newer) cursor.version();
    node.children = kind === 'instance' ? [cursor.i32()] : cursor.i32s();
    if (kind === 'partition') {
        if (cursor.major >= 10) cursor.version();
        cursor.skip(4);
        node.file = cursor.text();
    } else if (kind === 'switch') {
        if (newer) cursor.version();
        const chosen = node.children[cursor.i32()];
        node.children = chosen === undefined ? [] : [chosen];
    }
    return node;
}

// Whether those further down the tree count (`final`), and whether this one does
// all the same (`force`) or never.
function attributeIn(cursor) {
    if (cursor.major > 8) cursor.version();
    const state = cursor.u8();
    cursor.skip(4);
    const final = cursor.major >= 10 ? cursor.u32() !== 0 : (state & 1) === 1;
    if (cursor.major > 8) cursor.version();
    return { final, force: (state & 2) !== 0, ignored: (state & 4) !== 0 };
}

// Row by row, with points as rows too, which is unc's order as it is. Only what
// differs from no turn and no move is there.
function matrixIn(cursor) {
    const stored = cursor.u16();
    const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const which = matrix.map((_, k) => k).filter((k) => stored & (0x8000 >> k));
    // (Some writers keep them as eight bytes.)
    const wide = which.length > 0 && cursor.left >= which.length * 8;
    for (const k of which) matrix[k] = wide ? cursor.f64() : cursor.f32();
    if (!matrix.every(Number.isFinite)) throw new Error('not a matrix');
    return matrix;
}

// The colour it has in plain light: red, green, blue and how solid it is.
function colourIn(cursor) {
    const flags = cursor.u16();
    const old = cursor.major < 9;
    cursor.skip(old && (flags & 3) === 3 ? 4 : 16);
    const colour = [cursor.f32(), cursor.f32(), cursor.f32(), cursor.f32()].map((one) => Math.min(1, Math.max(0, one || 0)));
    // (How solid it is only counts where it is said to be mixed with what is behind.)
    if (!(flags & 0x10)) colour[3] = 1;
    return colour;
}

// The table that says which properties each node has, as pairs of a key and a
// value up to a 0.
function give(cursor, nodes, atoms) {
    cursor.skip(2);
    for (let left = cursor.count(8); left > 0; left--) {
        const node = nodes.get(cursor.i32());
        for (let key = cursor.i32(); key; key = cursor.i32()) {
            const value = atoms.get(cursor.i32());
            const name = atoms.get(key)?.text;
            if (!node || !value) continue;
            if (value.segment) node.late.push({ ...value, key: name });
            // It ends in what part it is an example of and which: Bolt.part;0;0:
            else if (name === 'JT_PROP_NAME') node.name = value.text.replace(/^;+/, '').replace(/;.*$/s, '').replace(/\.(part|asm)$/i, '').trim();
            else if (name === 'JT_PROP_MEASUREMENT_UNITS') node.units = value.text.toLowerCase();
        }
    }
}
