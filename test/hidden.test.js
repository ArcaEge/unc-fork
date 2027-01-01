// Bodies that were hidden when a Fusion design was saved.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readHistoryOf } from '../src/formats/fusion/history.js';
import { bodyRecords, nameOf } from '../src/formats/fusion/names.js';
import { withHistory } from '../src/formats/fusion/rollback.js';

// A cube of side `s` with its corner at (x, 0, 0), as the B-rep reader gives it.
function cube(x, s) {
    const at = (k) => [k & 1, (k >> 1) & 1, (k >> 2) & 1];
    const faces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    const triangles = faces.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]).flatMap((k) => { const [i, j, l] = at(k); return [x + i * s, j * s, l * s]; });
    return { triangles: Float32Array.from(triangles), normals: null, edges: null, faceStarts: [0, 2, 4, 6, 8, 10], faceMaterials: [] };
}
const record = (number, x, s, more) => ({ number, area: 6 * s * s, centre: [x + s / 2, s / 2, s / 2], volume: s ** 3, ...more });

// A design of one component that draws the first of these bodies.
const drawn = () => ({ name: 'Body1', triangles: cube(0, 2).triangles, area: 24, color: [1, 0, 0] });
const crewOf = (states) => ({ open: async () => ({ states: [...states.keys()], state: async (n) => states.get(n), ahead() {} }) });
const painting = () => {
    const colour = () => null;
    colour.paint = (body, appearance) => { body.color = appearance === 'BLUE' ? [0, 0, 1] : [0.5, 0.5, 0.5]; };
    return colour;
};
const entry = { size: 1 };

test('gives each hidden body its name, its colour and what the design measured', async () => {
    const finals = [{ ...cube(0, 2), finished: 0 }, { ...cube(5, 1), finished: 1 }, null, { ...cube(9, 3), finished: 3 }];
    // Not in the bodies' order, and with one that is gone.
    const records = [record(4, 9, 3, { name: 'Lid', appearance: 'BLUE' }), record(1, 0, 2), { number: 3, area: 0, centre: null }, record(2, 5, 1)];
    const component = { bodies: [drawn()] };
    const states = await readHistoryOf(crewOf(new Map([[1, finals.slice(0, 1)], [2, finals]])), entry, component, { records, own: true }, null, painting());
    const { bodies, refused } = states.hidden();
    assert.deepEqual(refused, []);
    assert.deepEqual(bodies.map((body) => [body.name, body.hidden, body.area, body.volume, body.color]), [
        ['Body2', true, 6, 1, [0.5, 0.5, 0.5]],
        ['Lid', true, 54, 27, [0, 0, 1]],
    ]);
    // Rolled back, they are still the hidden ones.
    assert.deepEqual((await states(2)).map((body) => [body.name, body.hidden]), [['Body1', false], ['Body2', true], ['Lid', true]]);
});

test('a drawn body is never hidden too, though its exact shape came out a little different', async () => {
    const finals = [{ ...cube(0, 2.4), finished: 0 }];
    const states = await readHistoryOf(crewOf(new Map([[1, finals]])), entry, { bodies: [drawn()] }, { records: [record(1, 0, 2)], own: true }, null, painting());
    assert.deepEqual(states.hidden(), { bodies: [], refused: [] });
});

test('a drawn body is told from a hidden one that fills the same box', async () => {
    // One was made from a copy of the other, and has a hollow more.
    const hollow = cube(0.5, 1);
    const whole = cube(0, 2);
    const last = { ...whole, triangles: Float32Array.from([...whole.triangles, ...hollow.triangles]), faceStarts: [...whole.faceStarts, ...hollow.faceStarts.map((k) => k + 12)] };
    const finals = [{ ...whole, finished: 0 }, { ...last, finished: 1 }];
    const records = [record(1, 0, 2), { ...record(2, 0, 2), area: 30, volume: 7 }];
    const body = { name: 'Body2', triangles: last.triangles.slice(), area: 30, color: [1, 0, 0] };
    // A shape of one point, which says whose it is.
    const shape = async (number, k) => Float64Array.from([0, 1, k, 0, 0, 0, 0]);
    const crew = (bodies) => ({ open: async () => ({ states: [1], state: async () => bodies, ahead() {}, shape }) });
    for (const order of [[0, 1], [1, 0]]) {
        const states = await readHistoryOf(crew(order.map((k) => finals[k])), entry, { bodies: [body] }, { records, own: true }, null, painting());
        assert.deepEqual((await states.exact(body)).vertices, [[order.indexOf(1), 0, 0]]);
        assert.deepEqual(states.hidden().bodies.map(({ name, faceStarts }) => [name, faceStarts.length]), [['Body1', 6]]);
    }
});

test("a body whose shape isn't in the file has none, rather than another's", async () => {
    const crew = { open: async () => ({ states: [1], state: async () => [{ ...cube(0, 2), finished: 0 }], ahead() {}, shape: async () => Float64Array.from([0, 0, 0, 0]) }) };
    const exactOf = async (body) => (await readHistoryOf(crew, entry, { bodies: [body] }, { records: [record(1, 0, 2)], own: true }, null, painting())).exact(body);
    assert.ok(await exactOf(drawn()));
    assert.equal(await exactOf({ ...drawn(), triangles: Float32Array.from([...cube(0, 2).triangles, ...cube(0.5, 1).triangles]) }), null);
});

test('one the design knows nothing of, and far too big, is left as a name', async () => {
    const finals = [{ ...cube(0, 2), finished: 0 }, { ...cube(0, 900), finished: 1 }];
    const states = await readHistoryOf(crewOf(new Map([[1, finals]])), entry, { bodies: [drawn()] }, { records: [record(1, 0, 2)], own: true }, null, painting());
    assert.deepEqual(states.hidden(), { bodies: [], refused: ['Body2'] });
});

test('a component is placed, and its hidden bodies with it', async () => {
    const moved = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1];
    const finals = [{ ...cube(5, 1), finished: 0 }];
    const states = await readHistoryOf(crewOf(new Map([[1, finals]])), entry, { bodies: [] }, { records: [record(7, 5, 1)], own: false }, moved, painting());
    const [body] = states.hidden().bodies;
    assert.equal(body.name, 'Body7');
    assert.equal(Math.min(...body.triangles.filter((_, k) => k % 3 === 0)), 15);
    assert.deepEqual(body.centreOfMass, [15.5, 0.5, 0.5]);
});

test('loadHidden adds them to their components, once', async () => {
    const component = { bodies: [drawn()], hidden: ['Body2', 'Body3'] };
    const found = { name: 'Body2', hidden: true };
    let read = 0;
    const brepHistory = Object.assign(async () => { read++; return Object.assign(() => [], { states: [], hidden: () => ({ bodies: [found], refused: ['Body3'] }) }); }, { size: 1, forget() {} });
    const design = withHistory({ components: [component], timeline: [], links: [], hiddenBodies: ['Body2', 'Body3'], brepHistory });
    // With no worker to do it in, not unless asked for.
    assert.equal(await design.loadHidden({ ahead: true }), null);
    const both = await Promise.all([design.loadHidden(), design.loadHidden()]);
    assert.deepEqual(both[0], [{ component: 0, body: found }]);
    assert.equal(both[0], both[1]);
    assert.equal(read, 1);
    assert.deepEqual(component.bodies.map((body) => body.name), ['Body1', 'Body2']);
    assert.deepEqual([component.hidden, design.hiddenBodies], [['Body3'], ['Body3']]);
    design.dispose();
});

test("reads what a body was renamed to and its appearance from the design's record of it", () => {
    const MATERIAL = '00000000-0000-0000-0000-00000000000A';
    const LOOK = '00000000-0000-0000-0000-00000000000B';
    const FACE = '00000000-0000-0000-0000-00000000000C';
    const LIBRARY = '00000000-0000-0000-0000-00000000000D';
    const segment = (name, material, faces, converted) => {
        const bytes = [];
        const u32 = (value) => { for (let k = 0; k < 4; k++) bytes.push((value >>> (8 * k)) & 255); };
        const text = (value) => { u32(value.length); for (const letter of value) bytes.push(letter.charCodeAt(0) & 255, letter.charCodeAt(0) >> 8); };
        const f64 = (value) => bytes.push(...new Uint8Array(Float64Array.of(value).buffer));
        const gap = (n) => { for (let k = 0; k < n; k++) bytes.push(0); };
        gap(130);
        u32(3); bytes.push(0x31, 0x32, 0x33); u32(41); gap(4);
        text('0_41'); u32(0); f64(24); gap(8); [1, 1, 1].forEach(f64); gap(40);
        text('00000000-0000-0000-0000-00000000000c'); gap(16); u32(6); gap(40);
        const entry = (id, called) => { text(id + '_Post2015'.repeat(converted)); text(LIBRARY); gap(4); text(called); };
        for (let k = 0; k < faces; k++) { entry(FACE, 'Prism-1'); gap(4); text('00000000-0000-0000-0000-00000000000e'); gap(24); }
        entry(MATERIAL, material); gap(6);
        if (name) text(name);
        gap(28); entry(LOOK, 'Prism-2'); gap(300);
        return Uint8Array.from(bytes);
    };
    for (const [name, ...rest] of [[null, 'PrismMaterial-018', 0, 0], ['Lid', 'Steel', 0, 1], ['Käse 2', 'MaterialInv_037', 12, 150]]) {
        const [found] = bodyRecords(segment(name, ...rest), [41]);
        assert.equal(found.number, 6);
        assert.equal(found.area, 24);
        assert.equal(found.appearance, LOOK);
        assert.equal(nameOf(found), name || 'Body6');
    }
});
