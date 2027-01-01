// Parasolid files, made up for the tests: as text and as both kinds of
// binary, laid out as several versions have it.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readHeader } from '../src/formats/parasolid/header.js';
import { readShapes } from '../src/formats/parasolid/shapes.js';
import { createUnc } from '../src/index.js';
import { ready } from '../src/kernels/module.js';
import { joinedBody } from '../src/kernels/parasolid.js';
import { schemaText } from '../src/kernels/parasolid-schema.js';
import { parasolidBox } from './files.js';
import { mesher } from './occt.js';

const unc = createUnc({ mesher });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a} should be ${b}`);
const SIZE = [0.01, 0.02, 0.03];
const box = (options = {}) => parasolidBox(SIZE, { schema: schemaText(options.version ?? null), ...options });
const bodiesOf = (design) => design.components.flatMap((component) => component.bodies);
const middle = ({ triangles }) => [0, 1, 2].map((axis) => {
    const along = triangles.filter((_, k) => k % 3 === axis);
    return (Math.min(...along) + Math.max(...along)) / 2;
});

for (const [form, name] of [['text', 'box.x_t'], ['big', 'box.x_b'], ['little', 'box.X_B'], ['text', 'box.xmt_txt'], ['big', 'box.xmt_bin']]) {
    for (const version of [null, 7005, 9002, 10004, 12006, 14000, 19008, 25001, 28101, 30100, 34000, 38101]) {
        test(`${name}, ${form}, is a closed box in ${version ? `schema ${version}` : 'nodes that say their layout'}`, async () => {
            const design = await unc.open(box({ form, version }), { name });
            const bodies = bodiesOf(design);
            assert.equal(bodies.length, 1);
            assert.equal(bodies[0].faceStarts.length, 6);
            assert.equal(bodies[0].edgeStarts.length, 12);
            assert.equal(bodies[0].edges.length, 12 * 6);
            const { volume, area, closed, size } = design.properties(bodies);
            near(volume, 6);
            near(area, 22);
            assert.equal(closed, true);
            size.forEach((length, k) => near(length, k + 1));
        });
    }
}

test("a Parasolid file's own numbers after each node are passed over", async () => {
    for (const form of ['text', 'big', 'little']) {
        const design = await unc.open(box({ form, user: 3 }), { name: 'box.x_t' });
        near(design.properties(bodiesOf(design)).volume, 6);
    }
});

test('a Parasolid file has names, face colours and what its header says', async () => {
    const design = await unc.open(box({ name: 'Bracket', colour: [1, 0.5, 0] }), { name: 'part.x_t' });
    const [body] = bodiesOf(design);
    assert.equal(design.name, 'part');
    assert.equal(body.name, 'Bracket');
    assert.deepEqual([...body.colors.slice(18, 21)], [1, 0.5, 0]);
    assert.notDeepEqual([...body.colors.slice(0, 3)], [1, 0.5, 0]);
    assert.equal(body.faceSurfaces[1].kind, 'plane');
    assert.deepEqual(design.details, [['Created', '2026-01-02'], ['Made with', 'A made-up program'], ['Parasolid version', '13.0']]);
});

test('a ball that is half a circle turned is drawn, though it has no edges', async () => {
    const design = await unc.open(box({ ball: 0.01 }), { name: 'ball.x_t' });
    const [ball] = bodiesOf(design);
    const t = ball.triangles;
    let volume = 0;
    for (let i = 0; i < t.length; i += 9) volume += (t[i] * (t[i + 4] * t[i + 8] - t[i + 5] * t[i + 7]) + t[i + 1] * (t[i + 5] * t[i + 6] - t[i + 3] * t[i + 8]) + t[i + 2] * (t[i + 3] * t[i + 7] - t[i + 4] * t[i + 6])) / 6;
    assert.ok(volume > 4.1 && volume < 4.19, `${volume} cm3`);
    for (let i = 0; i < t.length; i += 3) assert.ok(Math.abs(Math.hypot(t[i], t[i + 1], t[i + 2]) - 1) < 1e-4);
    assert.ok([0, 1, 2].every((k) => Math.abs(ball.normals[k] - t[k]) < 0.1));
});

test('a body meshed a few faces at a time is the same as in one go', async () => {
    await ready();
    const { transmit, schema } = readHeader(box({ colour: [1, 0.5, 0] }));
    const shapes = readShapes(transmit, schema);
    const whole = joinedBody([shapes.body(0)]);
    // (The last is asked for more faces than are left.)
    const pieces = joinedBody([0, 2, 4].map((from) => shapes.body(0, { from, count: from === 4 ? 9 : 2 })));
    for (const key of ['triangles', 'normals', 'faceStarts', 'faceSurfaces', 'faceColors', 'approximate']) assert.deepEqual(pieces[key], whole[key], key);
    // Each edge is there once, though most are between faces of two pieces, in
    // the order that they are met.
    const edgesOf = ({ edges, edgeStarts }) => Array.from(edgeStarts, (at, k) => String(edges.slice(at * 6, edgeStarts[k + 1] === undefined ? edges.length : edgeStarts[k + 1] * 6))).sort();
    assert.deepEqual(edgesOf(pieces), edgesOf(whole));
    assert.equal(pieces.edgeNodes, undefined);
});

test('a Parasolid assembly has each part where it is, drawn once', async () => {
    const places = [{ move: [0.1, 0, 0] }, { turn: [0, -1, 0, 1, 0, 0, 0, 0, 1], move: [0, 0.2, 0], called: 'Lid:2' }, { turn: [-1, 0, 0, 0, 1, 0, 0, 0, 1], move: [0, 0, 0.3] }];
    for (const form of ['text', 'big']) {
        const design = await unc.open(box({ form, version: 30100, name: 'Box', places }), { name: 'assembly.x_t' });
        assert.deepEqual(design.components.map(({ name, parent }) => [name, parent ?? null]), [[null, null], ['Box', 0], ['Lid', 0], ['Box', 0]]);
        const bodies = bodiesOf(design);
        assert.deepEqual(bodies.map((body) => Boolean(body.copy)), [false, true, false]);
        middle(bodies[0]).forEach((v, k) => near(v, [10.5, 1, 1.5][k]));
        middle(bodies[1]).forEach((v, k) => near(v, [-1, 20.5, 1.5][k]));
        // This one is mirrored, and still faces outwards.
        middle(bodies[2]).forEach((v, k) => near(v, [-0.5, 1, 31.5][k]));
        let six = 0;
        const t = bodies[2].triangles;
        for (let k = 0; k < t.length; k += 9) six += t[k] * (t[k + 4] * t[k + 8] - t[k + 5] * t[k + 7]) - t[k + 1] * (t[k + 3] * t[k + 8] - t[k + 5] * t[k + 6]) + t[k + 2] * (t[k + 3] * t[k + 7] - t[k + 4] * t[k + 6]);
        near(six / 6, 6);
        // Where the first was put is where its faces are measured.
        near(bodies[0].faceSurfaces[0].point[0], 10);
        design.dispose();
    }
});

test('a Parasolid part is written to STEP from its exact shape', async () => {
    const places = [{ move: [0.1, 0, 0] }, { move: [0, 0.2, 0] }];
    const design = await unc.open(box({ places }), { name: 'assembly.x_t' });
    const { blob, flat } = await design.export([{ name: 'Boxes', bodies: bodiesOf(design) }], 'step');
    assert.deepEqual(flat, []);
    const again = await unc.open(await blob.arrayBuffer(), { name: 'boxes.step' });
    const bodies = bodiesOf(again);
    assert.equal(bodies.length, 2);
    near(again.properties(bodies).volume, 12);
    middle(bodies[1]).forEach((v, k) => near(v, [0.5, 21, 1.5][k]));
    design.dispose();
});

test("a Parasolid file that can't be read says why", async () => {
    const quiet = console.error;
    console.error = () => {};
    try {
        const whole = box();
        await assert.rejects(unc.open(whole.slice(0, whole.length - 900), { name: 'a.x_t' }), /ends early/);
        await assert.rejects(unc.open(new Uint8Array(300).fill(7), { name: 'a.x_b' }), /isn't a Parasolid file/);
        const old = parasolidBox(SIZE, { schema: schemaText(7000), version: 5059 });
        await assert.rejects(unc.open(old, { name: 'a.x_t' }), /older than 7/);
    } finally {
        console.error = quiet;
    }
});
