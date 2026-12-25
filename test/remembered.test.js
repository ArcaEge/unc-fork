import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brepMesher } from '../src/formats/fusion/exact.js';

// A Fusion design's exact shapes, kept by unc's `remember`, come back without
// being meshed again, the bodies that couldn't be meshed included.
const body = (size) => ({ name: 'Body', triangles: Float32Array.from({ length: size }, (_, k) => k), faceStarts: Uint32Array.of(0) });

function keeper(kept) {
    const asked = [];
    const remember = async (bytes, what, make) => {
        asked.push(what);
        return kept.get(bytes.length) ?? make();
    };
    return { asked, remember };
}

test('a file kept before comes back without meshing, its empty places as null', async () => {
    const kept = new Map([[3, Object.assign([body(9), { none: true }], { root: null, missing: [] })]]);
    const { asked, remember } = keeper(kept);
    const mesher = brepMesher(remember);
    const bodies = await mesher.mesh(Uint8Array.of(1, 2, 3));
    assert.deepEqual(asked, ['fusion-brep']);
    assert.equal(bodies.length, 2);
    assert.deepEqual(Array.from(bodies[0].triangles), Array.from(body(9).triangles));
    assert.equal(bodies[1], null);
    mesher.stop();
});

test('the same contents twice are asked for once and share their arrays', async () => {
    const kept = new Map([[3, Object.assign([body(6)], { root: null, missing: [] })]]);
    const { asked, remember } = keeper(kept);
    const mesher = brepMesher(remember);
    const [a, b] = await Promise.all([mesher.mesh(Uint8Array.of(4, 5, 6)), mesher.mesh(Uint8Array.of(4, 5, 6))]);
    assert.equal(asked.length, 1);
    assert.equal(a[0].triangles, b[0].triangles);
    // Other contents of the same length are their own file.
    kept.set(3, Object.assign([body(3)], { root: null, missing: [] }));
    const c = await mesher.mesh(Uint8Array.of(4, 5, 7));
    assert.equal(asked.length, 2);
    assert.equal(c[0].triangles.length, 3);
    mesher.stop();
});
