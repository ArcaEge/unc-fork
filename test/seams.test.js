// The edges that some formats need where a surface comes back to its start
// (src/export/seams.js), and the plainer shapes most need (plain.js).

import assert from 'node:assert/strict';
import test from 'node:test';
import { plainShapes } from '../src/export/plain.js';
import { withHalves, withSeams } from '../src/export/seams.js';

const circle = (z, radius, at = 0) => ({ a: at, b: at, from: 0, to: 2 * Math.PI, curve: { kind: 'ellipse', centre: [0, 0, z], major: [radius, 0, 0], minor: [0, radius, 0] } });
const shell = (faces) => [{ lump: 0, faces: faces.map((face) => ({ reversed: false, ...face })) }];
const go = (...edges) => edges.map((edge) => ({ edge: Math.abs(edge) - 1, backwards: edge < 0 }));
const side = { kind: 'cone', centre: [0, 0, 0], axis: [0, 0, 1], major: [1, 0, 0], sine: 0, cosine: 1, ratio: 1 };

// Each loop goes on from edge to edge, and each edge is taken once each way.
function closed({ edges, shells }) {
    const taken = edges.map(() => 0);
    for (const { loops } of shells.flatMap(({ faces }) => faces)) {
        for (const loop of loops) {
            loop.forEach(({ edge, backwards }, k) => {
                taken[edge] += backwards ? -1 : 1;
                const next = loop[(k + 1) % loop.length];
                assert.equal(backwards ? edges[edge].a : edges[edge].b, next.backwards ? edges[next.edge].b : edges[next.edge].a);
            });
        }
    }
    return taken.every((times) => times === 0);
}

const rod = (corner) => ({
    vertices: [[1, 0, 0], corner],
    edges: [circle(0, 1, 0), { ...circle(2, 1, 1), curve: { ...circle(2, 1).curve, major: [corner[0], corner[1], 0], minor: [-corner[1], corner[0], 0] } }],
    shells: shell([
        { surface: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, -1] }, loops: [go(-1)] },
        { surface: { kind: 'plane', point: [0, 0, 2], normal: [0, 0, 1] }, loops: [go(2)] },
        { surface: side, loops: [go(1), go(-2)] },
    ]),
});

test('gives a rod\'s side one loop, along its seam', () => {
    const made = withSeams(rod([1, 0, 2]));
    assert.ok(closed(made));
    assert.equal(made.edges.length, 3);
    assert.equal(made.shells[0].faces[2].loops.length, 1);
    assert.equal(made.shells[0].faces[2].loops[0].length, 4);
});

test('cuts an edge that has no corner where the seam comes, for both its faces', () => {
    const made = withSeams(rod([0, 1, 2]));
    assert.ok(closed(made));
    // (One end's circle is in two pieces now, on the side and on the end.)
    assert.deepEqual(made.shells[0].faces.map(({ loops }) => loops[0].length).sort(), [1, 2, 5]);
});

test('gives a whole ball and a whole ring their seams', () => {
    for (const [surface, count] of [[{ kind: 'sphere', centre: [0, 0, 0], radius: 1 }, 2], [{ kind: 'torus', centre: [0, 0, 0], axis: [0, 0, 1], major: 2, minor: 0.5, across: null }, 4]]) {
        const made = withSeams({ vertices: [], edges: [], shells: shell([{ surface, loops: [] }]) });
        assert.ok(closed(made));
        assert.equal(made.shells[0].faces[0].loops[0].length, count);
    }
});

test('takes a seam out again for a format that has none', () => {
    const [made] = plainShapes(withSeams(rod([1, 0, 2])), { seams: false, near: 1e-4 });
    assert.ok(closed(made));
    assert.equal(made.shells[0].faces[2].loops.length, 2);
    assert.equal(made.edges.length, 2);
});

test('makes a shape for each solid, and has an edge between only two faces', () => {
    const one = rod([1, 0, 2]);
    // The same rod again, as another solid that touches it all round one end.
    const two = { ...one, shells: [one.shells[0], { ...one.shells[0], lump: 1 }] };
    const made = plainShapes(two, { seams: true, near: 1e-4 });
    assert.equal(made.length, 2);
    for (const shape of made) assert.ok(closed(shape) && shape.edges.length === 2);
    const [joined] = plainShapes({ ...two, shells: two.shells.map((own) => ({ ...own, lump: 0 })) }, { seams: true, near: 1e-4 });
    assert.equal(joined.edges.length, 4);
});

test('a whole ball can be had in two halves', () => {
    const ball = { vertices: [], edges: [], shells: shell([{ surface: { kind: 'sphere', centre: [1, 2, 3], radius: 2 }, loops: [] }]) };
    const halves = withSeams(withHalves(ball));
    assert.equal(halves.shells[0].faces.length, 2);
    assert.ok(closed(halves));
});
