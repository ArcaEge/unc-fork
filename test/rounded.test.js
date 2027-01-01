// Round faces drawn with more sides. All made up, in centimetres.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnc, measure, rounded } from '../src/index.js';

await createUnc().ready();

const TURN = 2 * Math.PI;
const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
// A body from faces, each { pieces: [corners], normal(p) }, and edges as lists of points.
function body(faces, edges = [], more = {}) {
    const [triangles, normals, faceStarts, segments, edgeStarts] = [[], [], [], [], []];
    for (const { pieces, normal } of faces) {
        faceStarts.push(triangles.length / 9);
        for (const [a, ...rest] of pieces) {
            for (let k = 0; k + 1 < rest.length; k++) for (const p of [a, rest[k], rest[k + 1]]) { triangles.push(...p); normals.push(...normal(p)); }
        }
    }
    for (const points of edges) {
        edgeStarts.push(segments.length / 6);
        for (let k = 0; k + 1 < points.length; k++) segments.push(...points[k], ...points[k + 1]);
    }
    return { triangles: Float32Array.from(triangles), normals: Float32Array.from(normals), faceStarts, edges: Float32Array.from(segments), edgeStarts, ...more };
}
const ring = (n, r, z) => Array.from({ length: n + 1 }, (_, k) => [r * Math.cos((k % n) / n * TURN), r * Math.sin((k % n) / n * TURN), z]);
const strip = (low, high) => low.slice(1).map((_, k) => [low[k], low[k + 1], high[k + 1], high[k]]);
const up = () => [0, 0, 1];
const down = () => [0, 0, -1];
const back = (pieces) => pieces.map((piece) => [...piece].reverse());
// A plate, 2 wide and from z = 0 to 1, with a round hole through it, that
// widens from `r` below to `wide` above.
function plate(n, r, { wide = r, more } = {}) {
    const [a, b] = [ring(n, r, 0), ring(n, wide, 1)];
    const square = (z) => a.map((_, k) => { const [x, y] = [Math.cos(k / n * TURN), Math.sin(k / n * TURN)]; const s = 1 / Math.max(Math.abs(x), Math.abs(y)); return [x * s, y * s, z]; });
    const [c, d] = [square(0), square(1)];
    const slope = (wide - r);
    return body([
        { pieces: back(strip(a, b)), normal: ([x, y]) => { const l = Math.hypot(x, y); return unit([-x / l, -y / l, slope]); } },
        { pieces: back(strip(a, c)).map((p) => [...p].reverse()), normal: down },
        { pieces: strip(b, d).map((p) => [...p].reverse()), normal: up },
        { pieces: strip(c, d), normal: ([x, y]) => unit([x, y, 0]).map((v) => (Math.abs(v) > 0.7 ? Math.sign(v) : 0)) },
    ], [a, b], more);
}
const sidesOf = ({ triangles }) => Array.from({ length: triangles.length / 9 }, (_, t) => [0, 1, 2].map((k) => Array.from(triangles.subarray(t * 9 + k * 3, t * 9 + k * 3 + 3)))).flatMap(([a, b, c]) => [[a, b], [b, c], [c, a]]);
const middle = ([a, b]) => a.map((v, k) => (v + b[k]) / 2);
const across = ([x, y]) => Math.hypot(x, y);
// How many sides have no other triangle on them.
function open(one) {
    const count = new Map();
    for (const side of sidesOf(one)) { const key = side.map((p) => p.map((v) => v + 0).join()).sort().join('|'); count.set(key, (count.get(key) || 0) + 1); }
    return [...count.values()].filter((n) => n % 2).length;
}
const facesOf = ({ triangles, normals, faceStarts }, f) => { const [from, to] = [faceStarts[f] * 9, f + 1 < faceStarts.length ? faceStarts[f + 1] * 9 : triangles.length]; return { triangles: triangles.subarray(from, to), normals: normals.subarray(from, to) }; };

test('a hole gets more sides, all of them on the circle', () => {
    const before = plate(24, 0.5);
    const after = rounded(before);
    // 24 sides cut 0.0043 into the hole; now no side is 0.002 off.
    assert.ok(Math.min(...sidesOf(facesOf(before, 0)).map((side) => across(middle(side)))) < 0.4958);
    for (const side of sidesOf(facesOf(after, 0))) {
        for (const p of side) assert.ok(Math.abs(across(p) - 0.5) < 1e-6);
        assert.ok(across(middle(side)) > 0.498);
    }
    assert.ok(after.triangles.length > before.triangles.length);
    // The plate around it goes along, with no crack, and so do its edges. (It
    // has corners that are 0 on one face and 1e-17 on the next.)
    assert.equal(open(before), 6);
    assert.equal(open(after), 0);
    assert.deepEqual([after.faceStarts.length, after.edgeStarts.length], [4, 2]);
    assert.ok(after.edges.length >= before.edges.length * 2);
    for (let k = 0; k < after.edges.length; k += 3) assert.ok(Math.abs(across(after.edges.subarray(k, k + 2)) - 0.5) < 1e-6);
    // The normals still point into the hole, and up from the plate.
    const wall = facesOf(after, 0);
    for (let k = 0; k < wall.normals.length; k += 3) assert.ok(wall.normals[k] * wall.triangles[k] + wall.normals[k + 1] * wall.triangles[k + 1] < -0.4999);
    assert.ok(facesOf(after, 2).normals.every((v, k) => v === (k % 3 === 2 ? 1 : 0)));
    // It was told what it is, and the one it was made of is as it was.
    assert.equal(after.faceSurfaces[0].kind, 'cylinder');
    assert.ok(Math.abs(after.faceSurfaces[0].radius - 0.5) < 1e-6);
    assert.equal(before.triangles.length, plate(24, 0.5).triangles.length);
});

test('a hole that widens stays a cone', () => {
    const after = rounded(plate(24, 0.4, { wide: 0.6 }));
    assert.equal(after.faceSurfaces[0].kind, 'cone');
    assert.equal(open(after), 0);
    for (const side of sidesOf(facesOf(after, 0))) {
        for (const p of side) assert.ok(Math.abs(across(p) - 0.4 - 0.2 * p[2]) < 1e-5);
    }
});

test('a curve whose surface nobody knows goes by its normals', () => {
    // An elliptic tube.
    const n = 24;
    const at = (k, z) => [0.5 * Math.cos((k % n) / n * TURN), 0.3 * Math.sin((k % n) / n * TURN), z];
    const low = Array.from({ length: n + 1 }, (_, k) => at(k, 0));
    const high = low.map(([x, y]) => [x, y, 1]);
    const tube = body([{ pieces: strip(low, high), normal: ([x, y]) => unit([x / 0.25, y / 0.09, 0]) }], [low, high]);
    const after = rounded(tube, { off: 0.0005 });
    assert.equal(after.faceSurfaces[0], null);
    const off = (one) => Math.max(...sidesOf(one).map((side) => { const [x, y] = middle(side); return Math.abs(Math.hypot(x / 0.5, y / 0.3) - 1); }));
    assert.ok(off(after) < off(tube) / 3, `${off(after)} of ${off(tube)}`);
    // However long those are: some come a tenth as long as they should.
    const short = rounded({ ...tube, normals: tube.normals.map((v) => v / 10) }, { off: 0.0005 });
    assert.equal(short.triangles.length, after.triangles.length);
    for (let k = 0; k < short.normals.length; k += 3) assert.ok(Math.abs(Math.hypot(...short.normals.subarray(k, k + 3)) - 1) < 1e-6);
});

test('a rim that goes round past a corner near it is laid another way', () => {
    // The plate's top has a corner just beside the hole, nearer to the middle
    // of a side than the circle is to that side.
    const hole = ring(12, 0.5, 0);
    const near = [0.5 * 1.004 * Math.cos(TURN / 24 * 0.3), 0.5 * 1.004 * Math.sin(TURN / 24 * 0.3), 0];
    const far = [2, 0.2, 0];
    const flat = { pieces: [[hole[0], near, hole[1]], [hole[1], near, far], [hole[0], far, near]], normal: up };
    const wall = { pieces: back(strip(hole.map(([x, y]) => [x, y, -1]), hole)).map((p) => p), normal: ([x, y]) => [-x * 2, -y * 2, 0] };
    const after = rounded(body([wall, flat], [hole]));
    const { triangles } = facesOf(after, 1);
    for (let t = 0; t < triangles.length; t += 9) {
        const [ax, ay, , bx, by, , cx, cy] = triangles.subarray(t, t + 9);
        assert.ok((bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > -1e-9);
    }
    assert.ok(Math.min(...sidesOf(facesOf(after, 0)).map((side) => across(middle(side)))) > 0.498);
});

test('colours go along, flat bodies and unknown ones stay as they are', () => {
    const grey = plate(24, 0.5);
    const colors = new Float32Array(grey.triangles.length).fill(0.25);
    colors.fill(0.75, 0, grey.faceStarts[1] * 9);
    const after = rounded({ ...grey, colors });
    assert.equal(after.colors.length, after.triangles.length);
    assert.ok(after.colors.subarray(0, after.faceStarts[1] * 9).every((v) => v === 0.75));
    assert.ok(after.colors.subarray(after.faceStarts[1] * 9).every((v) => v === 0.25));
    assert.equal(rounded({ ...grey, normals: null }), null);
    assert.equal(rounded(body([{ pieces: [[[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]], normal: up }])), null);
    assert.equal(rounded({ triangles: new Float32Array(0), normals: new Float32Array(0), faceStarts: [] }), null);
    // No more triangles than asked for.
    const few = rounded(grey, { most: grey.triangles.length / 9 + 10 });
    assert.ok(!few || few.triangles.length / 9 <= grey.triangles.length / 9 + 10);
});

test('the gaps are the same measured on the rounder mesh', () => {
    const hole = plate(24, 0.5);
    const shaft = body([{ pieces: strip(ring(24, 0.49, -0.5), ring(24, 0.49, 1.5)), normal: ([x, y]) => unit([x, y, 0]) }]);
    const gap = (one, two) => measure.clearance([{ ...one, matrix: null }], [{ ...two, matrix: null }], { within: 0.03 });
    const [before, after] = [gap(shaft, hole), gap(rounded(shaft), rounded(hole))];
    for (const found of [before, after]) {
        assert.ok(Math.abs(found.gap - 0.01) < 1e-5);
        assert.deepEqual(found.sides[0].diameters.map((d) => Number(d.toFixed(4))), [0.98, 1]);
    }
});

test('freeform faces can be left further off than holes and shafts', () => {
    const n = 24;
    const at = (k, z) => [0.5 * Math.cos((k % n) / n * TURN), 0.3 * Math.sin((k % n) / n * TURN), z];
    const low = Array.from({ length: n + 1 }, (_, k) => at(k, 0));
    const tube = body([{ pieces: strip(low, low.map(([x, y]) => [x, y, 1])), normal: ([x, y]) => unit([x / 0.25, y / 0.09, 0]) }]);
    const count = (one, options) => rounded(one, options).triangles.length;
    assert.ok(count(tube, { freeform: 0.003 }) < count(tube));
    // (The plate's first face is its hole.)
    const hole = (options) => rounded(plate(24, 0.5), options).faceStarts[1];
    assert.equal(hole({ freeform: 0.003 }), hole());
});
