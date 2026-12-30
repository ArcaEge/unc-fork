// The formats that cadmpeg writes and reads (src/export/cadmpeg.js,
// src/formats/cadmpeg/).

import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnc } from '../src/index.js';
import { giveExact } from '../src/core/exact.js';
import { massOf } from '../src/core/mass.js';
import { listZip, unzipEntry } from '../src/core/zip.js';
import { stlBox } from './files.js';
import { mesher } from './occt.js';

const unc = createUnc({ mesher });
const near = (a, b, within) => assert.ok(Math.abs(a - b) <= within, `${a} is not ${b}`);
const again = async ({ blob, extension }, options) => unc.open(blob, { name: `again.${extension}`, ...options });
const all = (design) => design.components.flatMap(({ bodies }) => bodies);
const volume = (design) => massOf(all(design).map(({ triangles }) => triangles)).volume;

// A box of 2 x 1 x 1 cm with a hole of radius 0.3 through it, along z: `at` is
// where its corner is.
function block([x, y, z] = [0, 0, 0]) {
    const at = (a, b, c) => [x + a, y + b, z + c];
    const vertices = [];
    for (const c of [0, 1]) for (const [a, b] of [[0, 0], [2, 0], [2, 1], [0, 1]]) vertices.push(at(a, b, c));
    vertices.push(at(1.3, 0.5, 0), at(1.3, 0.5, 1));
    const line = { kind: 'line' };
    const edges = [];
    for (const c of [0, 4]) for (let k = 0; k < 4; k++) edges.push({ a: c + k, b: c + ((k + 1) % 4), from: 0, to: 1, curve: line });
    for (let k = 0; k < 4; k++) edges.push({ a: k, b: k + 4, from: 0, to: 1, curve: line });
    for (const c of [0, 1]) edges.push({ a: 8 + c, b: 8 + c, from: 0, to: 2 * Math.PI, curve: { kind: 'ellipse', centre: at(1, 0.5, c), major: [0.3, 0, 0], minor: [0, 0.3, 0] } });
    const side = (k, normal) => ({ reversed: false, surface: { kind: 'plane', point: vertices[k], normal }, loops: [[{ edge: k, backwards: false }, { edge: 8 + ((k + 1) % 4), backwards: false }, { edge: 4 + k, backwards: true }, { edge: 8 + k, backwards: true }]] });
    return {
        vertices,
        edges,
        shells: [{ lump: 0, faces: [
            { reversed: false, surface: { kind: 'plane', point: at(0, 0, 0), normal: [0, 0, -1] }, loops: [[3, 2, 1, 0].map((edge) => ({ edge, backwards: true })), [{ edge: 12, backwards: false }]] },
            { reversed: false, surface: { kind: 'plane', point: at(0, 0, 1), normal: [0, 0, 1] }, loops: [[4, 5, 6, 7].map((edge) => ({ edge, backwards: false })), [{ edge: 13, backwards: true }]] },
            side(0, [0, -1, 0]), side(1, [1, 0, 0]), side(2, [0, 1, 0]), side(3, [-1, 0, 0]),
            { reversed: true, surface: { kind: 'cone', centre: at(1, 0.5, 0), axis: [0, 0, 1], major: [0.3, 0, 0], sine: 0, cosine: 1, ratio: 1 }, loops: [[{ edge: 12, backwards: true }], [{ edge: 13, backwards: false }]] },
        ] }],
    };
}
const VOLUME = 2 - Math.PI * 0.09;

const body = (name, color, place) => giveExact({ name, color, triangles: new Float32Array(9) }, async () => block(place));
const design = await unc.open(stlBox([10, 20, 30]), { name: 'Jig.stl' });
const parts = [
    { name: 'Left', bodies: [body('Block', [1, 0, 0], [0, 0, 0])] },
    { name: 'Right', bodies: [body('Block', [0, 0, 1], [5, 0, 0])] },
];

for (const format of ['step', 'iges', 'x_b', 'sldprt', 'f3d', 'fcstd', '3dm', 'usdz']) {
    test(`writes ${format} that opens again as it was`, async () => {
        const saved = await design.export(parts, format, { name: 'Jig' });
        assert.deepEqual(saved.flat, []);
        const back = await again(saved);
        assert.equal(all(back).length, 2);
        near(volume(back), 2 * VOLUME, 0.02);
        const xs = all(back).flatMap(({ triangles }) => Array.from(triangles).filter((_, k) => k % 3 === 0));
        near(Math.min(...xs), 0, 1e-3);
        near(Math.max(...xs), 7, 1e-3);
        back.dispose?.();
    });
}

test('writes SolidCraft with a STEP file for each part', async () => {
    const { blob, flat } = await design.export(parts, 'solidcraft', { name: 'Jig' });
    assert.deepEqual(flat, []);
    const entries = [...listZip(new Uint8Array(await blob.arrayBuffer()))].filter(([name]) => name.endsWith('.step')).map(([, entry]) => entry);
    assert.equal(entries.length, 2);
    for (const entry of entries) {
        const { buffer, byteOffset, length } = await unzipEntry(entry);
        const step = await unc.open(buffer.slice(byteOffset, byteOffset + length), { name: 'part.step' });
        near(volume(step), VOLUME, 0.01);
    }
});

test('writes whole balls and rings', async () => {
    const whole = (surface) => giveExact({ name: 'Whole', color: null, triangles: new Float32Array(9) }, async () => ({ vertices: [], edges: [], shells: [{ lump: 0, faces: [{ reversed: false, surface, loops: [] }] }] }));
    const bodies = [whole({ kind: 'sphere', centre: [0, 0, 0], radius: 1 }), whole({ kind: 'torus', centre: [5, 0, 0], axis: [0, 0, 1], major: 2, minor: 0.5 })];
    for (const format of ['step', 'iges', 'x_b', 'fcstd', '3dm']) {
        const saved = await design.export([{ name: 'Whole', bodies }], format);
        assert.deepEqual(saved.flat, []);
        assert.ok(!saved.losses.some(({ message }) => /surface model/.test(message)));
        near(volume(await again(saved)), (4 / 3) * Math.PI + Math.PI ** 2, 0.25);
    }
});

test('draws a body with many faces whole, and each of its edges once', async () => {
    // A prism with twenty sides, 1 cm high.
    const n = 20;
    const round = (k) => [Math.cos((2 * Math.PI * k) / n), Math.sin((2 * Math.PI * k) / n)];
    const vertices = [0, 1].flatMap((z) => Array.from({ length: n }, (_, k) => [...round(k), z]));
    const line = { kind: 'line' };
    const edges = [0, n].flatMap((c) => Array.from({ length: n }, (_, k) => ({ a: c + k, b: c + ((k + 1) % n), from: 0, to: 1, curve: line })));
    for (let k = 0; k < n; k++) edges.push({ a: k, b: k + n, from: 0, to: 1, curve: line });
    const sides = Array.from({ length: n }, (_, k) => k);
    const prism = { vertices, edges, shells: [{ lump: 0, faces: [
        { reversed: false, surface: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, -1] }, loops: [sides.toReversed().map((edge) => ({ edge, backwards: true }))] },
        { reversed: false, surface: { kind: 'plane', point: [0, 0, 1], normal: [0, 0, 1] }, loops: [sides.map((k) => ({ edge: n + k, backwards: false }))] },
        ...sides.map((k) => ({ reversed: false, surface: { kind: 'plane', point: vertices[k], normal: [...round(k + 0.5), 0] }, loops: [[{ edge: k, backwards: false }, { edge: 2 * n + ((k + 1) % n), backwards: false }, { edge: n + k, backwards: true }, { edge: 2 * n + k, backwards: true }]] })),
    ] }] };
    const saved = await design.export([{ name: 'Prism', bodies: [giveExact({ name: 'Prism', color: null, triangles: new Float32Array(9) }, async () => prism)] }], '3dm', { name: 'Prism' });
    const back = await again(saved);
    const [one] = all(back);
    assert.equal(one.faceStarts.length, n + 2);
    assert.equal(one.faceSurfaces.length, n + 2);
    assert.equal(one.edgeStarts.length, 3 * n);
    near(volume(back), (n / 2) * Math.sin((2 * Math.PI) / n), 1e-5);
});

test('a file whose shapes it can\'t read says what it is', async () => {
    const drawing = new Uint8Array(4096);
    drawing.set(new TextEncoder().encode('AC1032'));
    await assert.rejects(unc.open(drawing, { name: 'plan.dwg' }), /DWG|damaged/);
});

test('knows Creo\'s numbered files', () => {
    assert.equal(unc.formatOf('arm.prt.12').id, 'cadmpeg');
    assert.equal(unc.formatOf('notes.12'), null);
});
