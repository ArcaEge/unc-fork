// Fusion designs saved with no display meshes: finding their parts in the
// design segment, and bodies that are copies of others.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readComponents, readShapes } from '../src/formats/fusion/components.js';
import { copyBody, moveBody } from '../src/formats/fusion/copies.js';
import { placeComponent } from '../src/formats/fusion/scene.js';
import { readInside, readLinks, readOff } from '../src/formats/fusion/undrawn.js';

const ascii = (text) => [...new TextEncoder().encode(text)];
const wide = (text) => [...text].flatMap((letter) => [letter.charCodeAt(0), 0]);
const u32 = (value) => [...new Uint8Array(new Uint32Array([value]).buffer)];
const doubles = (values) => [...new Uint8Array(new Float64Array(values).buffer)];
// A record of `length` bytes: its class, its id, and what else is where.
function record(digits, id, length, parts = {}) {
    const bytes = new Uint8Array(length);
    bytes.set([...u32(3), ...ascii(digits), ...u32(id)]);
    for (const [at, part] of Object.entries(parts)) bytes.set(part, Number(at));
    return [...bytes];
}
const GUID = '12345678-1234-4234-8234-123456789012';

test("a stray record with the root's id doesn't hide the components", () => {
    const list = [3, 500, 600].flatMap((id) => [1, ...u32(id), 0, 0, 0, 0, 0, 0]);
    const root = [...ascii('ComponentsRoot'), ...new Array(8).fill(0), ...ascii('ComponentsRoot'), ...u32(3), ...list];
    const segment = new Uint8Array([
        ...root, ...record('457', 3, 800), ...record('312', 3, 800), ...record('312', 500, 800), ...record('312', 600, 800), ...new Array(800).fill(0),
    ]);
    const { components } = readComponents(segment);
    assert.deepEqual([...components.values()].map(({ section }) => section >= 0), [true, true, true]);
    assert.equal(components.get(500).section - components.get(3).section, 800);
});

test('a newer record of a B-rep file counts its bodies, each after its number', () => {
    const pairs = [[4, 900], [2, 901], [7, 902]].flatMap(([key, id]) => [...u32(key), ...u32(0), ...u32(id), ...u32(0)]);
    const segment = new Uint8Array([0, ...record('333', 77, 25, { 21: u32(3) }), ...pairs, ...new Array(20).fill(0), ...wide(`BREP.${GUID}.smbh`), ...new Array(40).fill(0)]);
    const shape = readShapes(segment).get(77);
    assert.deepEqual(shape.bodies, [900, 901, 902]);
    assert.equal(shape.keys.get(2), 901);
});

test('a linked design is where the matrix before its GUID says', () => {
    const matrix = doubles([1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 1, 7, 0, 0, 0, 1]);
    const segment = new Uint8Array([...record('478', 40, 600, { 300: matrix, 436: wide(GUID) }), ...record('478', 41, 200)]);
    const links = readLinks(segment, [GUID]);
    assert.deepEqual([...links.keys()], [40]);
    assert.deepEqual(links.get(40).matrix.slice(12, 15), [5, 6, 7]);
    // Cut off anywhere, it is left alone.
    for (let k = 0; k < segment.length; k += 37) assert.ok(readLinks(segment.subarray(0, k), [GUID]).size <= 1);
});

test('a copy of a body is that body, moved, whichever of them moves', () => {
    const body = { name: 'Screw', triangles: Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]), normals: Float32Array.from([1, 0, 0, 1, 0, 0, 1, 0, 0]), edges: null };
    const quarter = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1];
    const along = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 5, 0, 1];
    const copy = copyBody(body, quarter);
    assert.deepEqual([...copy.triangles], [10, 1, 0, 9, 0, 0, 10, 0, 1]);
    assert.deepEqual([...copy.normals.slice(0, 3)], [0, 1, 0]);
    assert.equal(copy.edges, null);
    assert.equal(copy.copy.of, body);
    // The one it is of goes elsewhere, and the copy stays.
    placeComponent({ bodies: [body], sketches: [] }, along);
    assert.deepEqual([...body.triangles.slice(0, 3)], [1, 5, 0]);
    assert.deepEqual([...copy.triangles], [10, 1, 0, 9, 0, 0, 10, 0, 1]);
    // The copy moves, and a copy of it is of the first too.
    assert.equal(moveBody(copy, along), true);
    const again = copyBody(copy);
    assert.equal(again.copy.of, body);
    assert.deepEqual([...again.triangles], [10, 6, 0, 9, 5, 0, 10, 5, 1]);
    // Spread, it has arrays of its own.
    assert.deepEqual([...{ ...copy }.triangles], [...again.triangles]);
});

// Records with a path to something in the design: ids of its own, and `inner`
// ones of a design it links to, then `rest`. One record lists those that count.
const item = (id) => [1, ...u32(id), ...u32(0), 0, 0, ...u32(7)];
const linked = (id) => [1, ...u32(id), ...u32(0), 1, ...new Array(8).fill(9), 0, ...u32(36), ...ascii(GUID), ...new Array(5).fill(0)];
const path = (id, own, inner, rest) => {
    const items = [...own.map(item), ...inner.map(linked)];
    return record('324', id, 24 + items.flat().length + 200, { 19: [1, ...u32(items.length), ...items.flat(), ...rest] });
};
const ids = (list) => [...u32(list.length), ...list.flatMap((id) => [1, ...u32(id), ...new Array(6).fill(0)])];
const listing = (list) => record('519', 6, 200, { 21: ids(list) });

test('what was hidden goes by all it is in, and by the records that still count', () => {
    const bulb = (id, chain, shown, inner = []) => path(id, [500, ...chain], inner, [0, shown, ...ids([...chain, ...inner])]);
    const segment = new Uint8Array([
        ...listing([10, 11, 12, 14]),
        ...bulb(10, [40], 0), ...bulb(11, [41, 42], 1), ...bulb(12, [41], 0, [77]),
        // Given up, and written again as it once was.
        ...bulb(13, [43], 0), ...bulb(14, [44], 1), ...bulb(14, [44], 0), ...record('300', 15, 40),
    ]);
    assert.deepEqual([...readOff(segment)], [['40', true], ['41,42', false], ['41,77', true], ['44', false]]);
    for (let k = 0; k < segment.length; k += 53) assert.ok(readOff(segment.slice(0, k)).size <= 4);
});

test('a design says where it has a part of one it links to', () => {
    const matrix = [1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 1, 7, 0, 0, 0, 1];
    const segment = new Uint8Array([
        ...listing([20, 21]), ...path(20, [41], [600, 77], [0, 1, ...doubles(matrix)]), ...path(21, [500, 40], [], [0, 1, ...doubles(matrix)]), ...record('300', 22, 40),
    ]);
    const [inside, ...others] = readInside(segment);
    assert.deepEqual(others, []);
    assert.deepEqual([inside.own, inside.inner, inside.matrix.slice(12, 15)], ['41', '77,600', [5, 6, 7]]);
});
