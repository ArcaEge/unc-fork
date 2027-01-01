// JT files (src/formats/jt/).

import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnc } from '../src/index.js';
import { schemaText } from '../src/kernels/parasolid-schema.js';
import { parasolidBox } from './files.js';

const unc = createUnc();
const all = (design) => design.components.flatMap(({ bodies }) => bodies);
const span = (body, axis) => { const list = Array.from(body.triangles).filter((_, k) => k % 3 === axis); return [Math.min(...list), Math.max(...list)].map((v) => Math.round(v * 1e4) / 1e4); };
// How much is inside a body, which is less than nothing if it is inside out.
const volume = ({ triangles: t }) => { let sum = 0; for (let k = 0; k < t.length; k += 9) sum += t[k] * (t[k + 4] * t[k + 8] - t[k + 5] * t[k + 7]) - t[k + 1] * (t[k + 3] * t[k + 8] - t[k + 5] * t[k + 6]) + t[k + 2] * (t[k + 3] * t[k + 7] - t[k + 4] * t[k + 6]); return Math.round((sum / 6) * 1e4) / 1e4; };

const USUAL = '2ac811d19b6b0080c7bb5997';
const PART = '38fb11d1a506006097bdc6e1';
const END = 'f'.repeat(32);

// Puts numbers after each other, as a file of this version has them.
function bytesOf(major) {
    const out = [];
    const number = (size, set) => (...values) => {
        for (const value of values) { const own = new DataView(new ArrayBuffer(size)); own[set](0, value, true); out.push(...new Uint8Array(own.buffer)); }
        return to;
    };
    const to = {
        out, major, u8: number(1, 'setUint8'), u16: number(2, 'setUint16'), i32: number(4, 'setInt32'), f32: number(4, 'setFloat32'),
        bytes: (list) => { for (const byte of list) out.push(byte); return to; },
        // (Most things have a version of their own since 9.)
        version: () => (major < 9 ? to : major < 10 ? to.u16(1) : to.u8(1)),
        offset: (value) => (major < 10 ? to.i32(value) : to.i32(value, 0)),
        guid: (id) => {
            const byte = id.match(/../g).map((two) => parseInt(two, 16));
            return to.bytes([3, 2, 1, 0, 5, 4, 7, 6].map((k) => byte[k])).bytes(byte.slice(8));
        },
        list: (values) => to.i32(values.length, ...values),
        text: (value) => to.i32(value.length).u16(...[...value].map((c) => c.charCodeAt(0))),
        // A packed list whose numbers are as they are, after what each is
        // guessed from: the last, or the line through the last two.
        packed: (values, from = null) => {
            const guess = { last: (k) => values[k - 1], stride: (k) => 2 * values[k - 1] - values[k - 2] }[from];
            const own = values.map((value, k) => (guess && k > 3 ? value - guess(k) : value));
            if (major < 9) return to.u8(0).list(own);
            return own.length ? to.i32(own.length).u8(0).i32(own.length * 32, ...own) : to.i32(0);
        },
    };
    return to;
}

const element = (to, type, id, fill) => {
    const body = bytesOf(to.major);
    fill(body);
    return to.i32(body.out.length + 21).guid(type).u8(0).i32(id).bytes(body.out);
};

const stored = async (raw) => new Uint8Array(await new Response(new Blob([new Uint8Array(raw)]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

// An .xz with everything in it as it is.
function xz(raw) {
    const block = [2, 0, 0x21, 1, 22, 0, 0, 0, 0, 0, 0, 0];
    const chunks = [];
    for (let at = 0; at < raw.length; at += 65536) { const some = raw.slice(at, at + 65536); chunks.push(at ? 2 : 1, (some.length - 1) >> 8, (some.length - 1) & 255, ...some); }
    chunks.push(0);
    while (chunks.length % 4) chunks.push(0);
    return new Uint8Array([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0, 0, 0, 0, 0, 0, 0, ...block, ...chunks, 0, 0, 0, 0]);
}

// A file with these segments, the first of which is its tree.
async function jt(version, segments) {
    const major = Math.trunc(version);
    const names = segments.map((_, k) => String(k + 1).padStart(32, '0'));
    const to = bytesOf(major);
    to.bytes(new TextEncoder().encode(`Version ${version} JT`.padEnd(75) + ' \n\r\n ')).u8(0).i32(0);
    const list = to.out.length + (major < 10 ? 4 : 8) + 16;
    to.offset(list).guid(names[0]);
    const data = [];
    for (const { type, body, packed } of segments) {
        const own = bytesOf(major).guid(names[data.length]).i32(type, 0);
        if (packed) {
            const raw = major < 10 ? await stored(body) : xz(body);
            own.i32(major < 10 ? 2 : 3, raw.length + 1).u8(major < 10 ? 2 : 3).bytes(raw);
        } else own.bytes(body);
        data.push(own.out);
    }
    let at = list + 4 + segments.length * (major < 10 ? 28 : 32);
    to.i32(segments.length);
    for (const [k, own] of data.entries()) { to.guid(names[k]).offset(at).i32(own.length, segments[k].type << 24); at += own.length; }
    for (const own of data) to.bytes(own);
    return new Uint8Array(to.out).buffer;
}

// The tree of a rig with one part in two places, which is red, or blue in the
// second, and has two meshes: one fine and one coarse. `exact` has its shape in
// another way instead.
function tree(major, { exact = false, units = 'Inches', file = null } = {}) {
    const to = bytesOf(major);
    const node = (type, id, attributes, fill = () => {}) => element(to, type, id, (body) => { body.version().i32(0).list(attributes); fill(body); });
    const group = (type, id, attributes, children) => node(type, id, attributes, (body) => { body.version().list(children); });
    const attribute = (type, id, state, fill) => element(to, type, id, (body) => { body.version().u8(state).i32(0); if (major >= 10) body.i32(state & 1); body.version(); fill(body); });
    node(`10dd103e${USUAL}`, 1, [], (body) => { body.version().list([2]); if (major >= 10) body.version(); body.i32(0).text('rig.jt'); });
    group(`ce357245${PART}`, 2, [], [3, 4]);
    node(`10dd102a${USUAL}`, 3, [], (body) => { body.version().i32(file ? 11 : 5); });
    node(`10dd102a${USUAL}`, 4, [20, 21], (body) => { body.version().i32(5); });
    group(`ce357244${PART}`, 5, [22], exact ? [] : [6]);
    group(`10dd102c${USUAL}`, 6, [], [7, 8]);
    node(`10dd1077${USUAL}`, 7, []);
    node(`10dd1077${USUAL}`, 8, []);
    node(`10dd103e${USUAL}`, 11, [], (body) => { body.version().list([]); if (major >= 10) body.version(); body.i32(0).text(file || ''); });
    // A quarter turn round z and 10 along x, and a colour that counts over the part's.
    attribute(`10dd1083${USUAL}`, 20, 0, (body) => { body.u16(0xcc08).f32(0, 1, -1, 0, 10); });
    for (const [id, colour, state] of [[21, [0, 0, 1, 1], 1], [22, [1, 0, 0, 0.5], 0]]) attribute(`10dd1030${USUAL}`, id, state, (body) => { body.u16(0x10).f32(0, 0, 0, 1, ...colour); });
    to.i32(16).guid(END);
    const text = (id, value) => element(to, `10dd106e${USUAL}`, id, (body) => { body.version().i32(0).version().text(value); });
    const late = (id, segment, type) => element(to, 'e0b05be5fbbd11d1a3a700aa00d10954', id, (body) => { body.version().i32(0).version().guid(String(segment).padStart(32, '0')).i32(type); });
    text(30, 'JT_PROP_NAME'); text(31, 'Rig.asm;0;0:'); text(32, 'Peg.part;0;1:'); text(33, 'JT_PROP_MEASUREMENT_UNITS'); text(34, units);
    text(35, 'JT_LLPROP_SHAPEIMPL'); text(36, 'JT_LLPROP_XTBREP');
    late(40, 2, 7); late(41, 3, 8);
    to.i32(16).guid(END);
    to.u16(1).i32(5, 2, 30, 31, 33, 34, 0, 5, 33, 34, ...(exact ? [36, 40] : []), 0, 3, 30, 32, 0, 7, 35, 40, 0, 8, 35, 41, 0);
    return { type: 1, body: to.out, packed: true };
}

// A peg with three sides, whose tip is at the top: 1 x 2 x 3.
const PEG = [[0, 0, 0], [0, 2, 0], [1, 0, 0], [0, 0, 3]];
const SIDES = [[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]];
// As strips, with each corner apart.
function oldPeg(finely) {
    const to = bytesOf(8);
    element(to, `10dd10ab${USUAL}`, 1, (body) => {
        const bits = finely ? 0 : 8;
        body.u16(0).u8(bits, 0, 0, 0).u16(1, 1).u8(0, 0, 0).u8(bits, 0, 0, 0).packed([0, 3, 6, 9, 12], 'stride');
        const corners = SIDES.flat();
        if (finely) body.i32(corners.length * 12, 0).f32(...corners.flatMap((k) => PEG[k]));
        else {
            for (const c of [0, 1, 2]) body.f32(0, [1, 2, 3][c]).u8(8);
            body.i32(4);
            for (const c of [0, 1, 2]) body.packed(PEG.map((point) => (point[c] ? 255 : 0)), 'last');
            // Each is told from the one two before it, and how that changed.
            const from = (k) => { const by = corners[k - 2] - corners[k - 4]; return corners[k - 2] + (by > -8 && by < 8 ? by : 2); };
            body.packed(corners.map((corner, k) => (k > 3 ? corner - from(k) : corner)));
        }
    });
    return { type: 7, body: to.out };
}
// As how its four sides, each with three corners, join at its four points.
function newPeg(major, whole) {
    const to = bytesOf(major);
    element(to, `10dd10ab${USUAL}`, 1, (body) => {
        body.version().version().i32(0, 0);
        if (major >= 10) body.i32(0).guid(END).u8(0).i32(0);
        body.version().i32(0).version();
        for (let k = 0; k < 8; k++) body.packed([[3, 3, 3], [3]][k] || []);
        body.packed([3, 3, 3, 3]).packed([0, 1, 2, 3]).packed([0, 0, 0, 0], 'last');
        for (let k = 0; k < 8; k++) body.packed(k === 1 ? [7, 7, 7, 7] : []);
        for (let k = major < 10 ? 2 : 1; k > 0; k--) body.packed([]);
        body.i32(0).packed([]).packed([]).i32(0);
        body.i32(1, 0).i32(0).i32(4, 12);
        body.i32(4).u8(3);
        const bits = (value) => { const view = new DataView(new ArrayBuffer(4)); view.setFloat32(0, value); return view.getInt32(0); };
        for (const c of [0, 1, 2]) body.f32(0, [1, 2, 3][c]).u8(whole ? 0 : 8);
        for (const c of [0, 1, 2]) {
            const own = PEG.map((point) => point[c]);
            if (!whole) body.packed(own.map((value) => (value ? 255 : 0)), 'last');
            else if (major >= 10) body.packed(own.map(bits), 'last');
            else body.packed(own.map((value) => bits(value) >>> 23), 'last').packed(own.map((value) => bits(value) & 0x7fffff), 'last');
        }
        body.i32(0);
    });
    return { type: 7, body: to.out };
}

const kinds = {
    '8.1 with its points whole': [8.1, oldPeg(true)], '8.1': [8.1, oldPeg(false)],
    '9.5 with its points whole': [9.5, newPeg(9, true)], '9.5': [9.5, newPeg(9, false)],
    '10.5 with its points whole': [10.5, newPeg(10, true)], '10.5': [10.5, newPeg(10, false)],
};
for (const [name, [version, mesh]] of Object.entries(kinds)) {
    test(`puts a part where each place of it is, from version ${name}`, async () => {
        const design = await unc.open(await jt(version, [tree(Math.trunc(version)), mesh, { type: 8, body: [] }]), { name: 'rig.jt' });
        assert.deepEqual(design.components.slice(1).map(({ name: own }) => own), ['Peg', 'Part1']);
        const [one, two] = all(design);
        assert.equal(one.faceStarts.length, 4);
        assert.equal(one.triangles.length, 4 * 9);
        assert.deepEqual([0, 1, 2].map((c) => span(one, c)), [[0, 2.54], [0, 5.08], [0, 7.62]]);
        assert.equal(volume(one), 16.3871);
        assert.deepEqual([one.color, two.color], [[1, 0, 0], [0, 0, 1]]);
        assert.deepEqual([one.opacity, two.opacity], [0.5, undefined]);
        // A quarter turn round z, and 10 inches along x.
        assert.deepEqual([0, 1, 2].map((c) => span(two, c)), [[20.32, 25.4], [0, 2.54], [0, 7.62]]);
        assert.equal(volume(two), 16.3871);
    });
}

test('reads a part that has only its exact shape', async () => {
const file = new Uint8Array(parasolidBox([0.02, 0.02, 0.02], { form: 'big', schema: schemaText(null) }));
    // (Without the lines that start a file of its own.)
    const box = file.subarray(file.findIndex((byte, k) => byte === 0x50 && file[k + 1] === 0x53 && !file[k + 2]));
    const own = element(bytesOf(9), '873a70e02ac911d19b6b0080c7bb5997', 1, (body) => { body.u16(2).i32(25, 0, 0, box.length).bytes(box); });
    const design = await unc.open(await jt(9.5, [tree(9, { exact: true, units: 'Millimeters' }), { type: 17, body: own.out, packed: true }]), { name: 'rig.jt' });
    assert.equal(all(design).length, 2);
    assert.deepEqual(span(all(design)[0], 2), [0, 2]);
});

test('finds a part in a file of its own', async () => {
    const mesh = newPeg(9, false);
    const part = await jt(9.5, [tree(9), mesh, { type: 8, body: [] }]);
    const rig = await jt(9.5, [tree(9, { file: 'parts\\Peg.jt' }), mesh, { type: 8, body: [] }]);
    const design = await unc.open(rig, { name: 'rig.jt', sibling: async (name) => (name === 'Peg.jt' ? part : null) });
    assert.equal(all(design).length, 3);
    assert.deepEqual((await unc.open(rig, { name: 'rig.jt' })).references, ['Peg.jt']);
});

test('draws the rest when a shape is damaged, and says so', async () => {
    const mesh = newPeg(9, false);
    await assert.rejects(unc.open(await jt(9.5, [tree(9), { type: 7, body: mesh.body.slice(0, 200) }]), { name: 'rig.jt' }), /can't be read yet/);
    await assert.rejects(unc.open(new TextEncoder().encode(`Version 7.0 JT${' '.repeat(99)}`).buffer, { name: 'rig.jt' }), /version 7 of JT/);
});
