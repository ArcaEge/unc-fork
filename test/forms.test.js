// What Fusion shows of a design with sculpted forms in it. (The files are made
// here.)

import assert from 'node:assert/strict';
import test from 'node:test';
import { readDesign } from '../src/formats/fusion/design.js';
import { readDirectory } from '../src/formats/fusion/directory.js';
import { isBare, readFormBodies } from '../src/formats/fusion/forms.js';
import { zipOf } from './files.js';

const joined = (...parts) => new Uint8Array(parts.flatMap((part) => [...part]));
const u32 = (...values) => new Uint8Array(Uint32Array.from(values).buffer);
const none = (count) => new Uint8Array(count);
const wide = (value) => joined(u32(value.length), new Uint8Array(Uint16Array.from(value, (c) => c.charCodeAt(0)).buffer));
const plain = (value) => joined(u32(value.length), new TextEncoder().encode(value));

// A segment and the directory beside it, from [class, id, what it holds] each.
const CLASSES = ['6C90740C', 'FA1F0081', 'D3937028', 'CD57BC48', 'E03784ED'];
const [FORM, SCULPTED, SOLID, BODIES, COMPONENT] = CLASSES;
const link = (id) => joined([1], u32(id, 0), none(2));
function segmentOf(...records) {
    const starts = [];
    let segment = none(0);
    for (const [name, id, ...holds] of records) {
        starts.push(u32(id, 0, segment.length, 0));
        segment = joined(segment, u32(3), new TextEncoder().encode(String(256 + CLASSES.indexOf(name))), u32(id, 0), ...holds);
    }
    const meta = joined(plain('FusionDesignSegmentType'), plain(''), wide('00000000-0000-0000-0000-000000000000'), none(9), u32(CLASSES.length),
        ...CLASSES.flatMap((name) => [plain(`${name}-0000-0000-0000-000000000000`), plain(''), u32(1), plain('Fusion'), u32(0)]),
        u32(0), u32(starts.length), ...starts, u32(0));
    return { segment, meta };
}

// A scene with a triangle for each body: which body it is, and how far along x.
// Each has its points with normals and then its corners, 84 bytes.
const triangle = (x) => joined(new Uint8Array(Float32Array.of(x, 0, 0, 0, 0, 1, x + 1, 0, 0, 0, 0, 1, x, 1, 0, 0, 0, 1).buffer), u32(0, 1, 2));
const scene = (...bodies) => ({
    world: joined(...bodies.flatMap(([id], k) => [wide('Face'), none(49), u32(7, 0, k * 84, 9, 9, 0, 3), none(8), u32(id).reverse(), none(9), wide('Body'), none(8)]), none(16)),
    mesh: joined(...bodies.map(([, x]) => triangle(x))),
});
const file = ({ world, mesh }, { segment, meta }, extra = {}) => zipOf({
    'x[Active]/OGS/DefaultScene/world': world, 'x[Active]/OGS/DefaultScene/stream_mesh_000': none(4), 'x[Active]/OGS/DefaultScene/Fusion_mesh_000': mesh,
    'x[Active]/FusionDesignSegmentType1/BulkStream.dat': segment, 'x[Active]/FusionDesignSegmentType1/MetaStream.dat': meta, ...extra,
});
const TSM = { 'x[Active]/TSplines.BlobParts/TSpline.1.tsm': none(4) };
const drawn = async (bytes) => (await readDesign(bytes)).components.flatMap((component) => component.bodies.map((one) => one.triangles[0]));

test('what was shaped in a form is left out, and what the form made of it is drawn', async () => {
    const both = scene([500, 0], [600, 9]);
    const held = segmentOf([FORM, 40, none(20), link(500), none(4)], [SCULPTED, 500, none(8)], [SOLID, 600, none(8)]);
    assert.deepEqual(await drawn(file(both, held, TSM)), [9]);
    // One that no form has is a body like any other.
    const free = segmentOf([FORM, 40, none(20), link(600), none(4)], [SCULPTED, 500, none(8)], [SOLID, 600, none(8)]);
    assert.deepEqual(await drawn(file(both, free, TSM)), [0, 9]);
});

test('what was shaped in a form is drawn when there is nothing else to see', async () => {
    const held = segmentOf([FORM, 40, none(20), link(500), none(4)], [SCULPTED, 500, none(8)]);
    assert.deepEqual(await drawn(file(scene([500, 0]), held, TSM)), [0]);
});

test('a form without a directory to look it up in is drawn as it was', async () => {
    const held = segmentOf([FORM, 40, none(20), link(500), none(4)], [SCULPTED, 500, none(8)]);
    assert.deepEqual(await drawn(file(scene([500, 0], [600, 9]), { ...held, meta: none(100) }, TSM)), [0, 9]);
    assert.equal(readFormBodies(held.segment, null).size, 0);
});

test('a component whose list of bodies is empty has none', () => {
    const list = (count) => segmentOf([COMPONENT, 10, none(30), link(20), none(200)], [BODIES, 20, none(15), u32(count), ...Array.from({ length: count }, (_, k) => link(600 + k)), none(8)]);
    for (const [count, bare] of [[0, true], [2, false]]) {
        const { segment, meta } = list(count);
        assert.equal(isBare(segment, readDirectory(meta, segment), 0), bare);
        assert.equal(isBare(segment, null, 0), false);
        assert.equal(isBare(segment, readDirectory(meta, segment), -1), false);
    }
});
