// Weighing a mesh, and telling whether it is closed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { measure } from '../src/index.js';

// A box's twelve triangles, each with corners of its own.
function box([w, d, h], [x, y, z] = [0, 0, 0]) {
    const corner = (k) => [x + (k & 1 ? w : 0), y + (k & 2 ? d : 0), z + (k & 4 ? h : 0)];
    const sides = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    return sides.flatMap(([a, b, c, d]) => [a, b, c, a, c, d].flatMap(corner));
}

test('a closed mesh has a volume and a middle, wherever it is', () => {
    for (const at of [[0, 0, 0], [-1, -1, -1], [500, -20, 3]]) {
        const { volume, centroid, closed } = measure.massOf(Float32Array.from(box([2, 3, 4], at)));
        assert.equal(closed, true);
        assert.ok(Math.abs(volume - 24) < 0.01, String(volume));
        assert.ok(centroid.every((v, k) => Math.abs(v - at[k] - [1, 1.5, 2][k]) < 0.05), String(centroid));
    }
});

test('corners a hair apart are one, and a missing triangle leaves it open', () => {
    const triangles = box([2, 3, 4]);
    assert.equal(measure.massOf(Float32Array.from(triangles, (v, k) => v + (k % 2 ? 1e-7 : 0))).closed, true);
    assert.equal(measure.massOf(Float32Array.from(triangles.slice(9))).closed, false);
    // Two boxes, one of them open.
    assert.equal(measure.massOf(Float32Array.from([...triangles, ...box([1, 1, 1], [9, 9, 9])])).closed, true);
    assert.equal(measure.massOf(Float32Array.from([...triangles, ...box([1, 1, 1], [9, 9, 9]).slice(9)])).closed, false);
    // Nothing at all, and numbers that aren't any.
    assert.deepEqual(measure.massOf(new Float32Array(0)), { volume: 0, centroid: [0, 0, 0], closed: false });
    assert.equal(measure.massOf(Float32Array.from([NaN, ...triangles.slice(1)])).closed, false);
});

test('a big mesh is weighed right too', () => {
    // A ball of 320,000 triangles.
    const n = 400;
    const at = (i, j) => { const [a, b] = [(Math.PI * i) / n, (2 * Math.PI * (j % n)) / n]; return i % n ? [Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a)] : [0, 0, i ? -1 : 1]; };
    const triangles = new Float32Array(n * (n - 1) * 2 * 9);
    let k = 0;
    const put = (...corners) => { for (const corner of corners) { triangles.set(corner, k); k += 3; } };
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            if (i < n - 1) put(at(i, j), at(i + 1, j), at(i + 1, j + 1));
            if (i) put(at(i, j), at(i + 1, j + 1), at(i, j + 1));
        }
    }
    const { volume, closed } = measure.massOf(triangles);
    assert.equal(closed, true);
    assert.ok(Math.abs(volume - (4 / 3) * Math.PI) < 0.001, String(volume));
});
