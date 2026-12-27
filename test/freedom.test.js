// What ties between two parts leave free.

import assert from 'node:assert/strict';
import test from 'node:test';
import { freedomOf } from '../src/assembly/freedom.js';

const near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) < 1e-6);
const pin = { kind: 'axes', point: [3, 2, 9], z: [0, 0, 1] };
const top = { kind: 'planes', point: [0, 0, 5], z: [0, 0, 1] };
const front = { kind: 'planes', point: [0, 7, 0], z: [0, 1, 0] };
const side = { kind: 'planes', point: [4, 0, 0], z: [1, 0, 0] };
const typeOf = (...ties) => freedomOf(ties, [], 20).joint?.type ?? null;

test('ties make the joint that lets the same things happen', () => {
    assert.equal(typeOf(pin), 'cylindrical');
    assert.equal(typeOf(top), 'planar');
    assert.equal(typeOf(pin, top), 'revolute');
    assert.equal(typeOf(top, front), 'slider');
    assert.equal(typeOf(top, front, side), 'fastened');
    assert.equal(typeOf(pin, front), 'slider');
    assert.equal(typeOf(pin, top, front), 'fastened');
    // Two pins side by side only slide.
    assert.equal(typeOf(pin, { ...pin, point: [8, 2, 0] }), 'slider');
    // A line along a plane, on parts that already lie flat on each other.
    assert.equal(typeOf(top, { kind: 'along', point: [1, 7, 5], z: [0, 0, 1], across: [0, 1, 0] }), 'pinSlot');
    assert.equal(typeOf(pin, { kind: 'parallel', point: [0, 0, 0], z: [0, 1, 0] }), 'slider');
    assert.equal(typeOf(pin, { kind: 'angle', point: [0, 0, 0], z: [1, 0, 0], across: [Math.SQRT1_2, Math.SQRT1_2, 0] }), 'slider');
    // Free to move two ways and not to turn: no one joint does that.
    assert.equal(typeOf(top, { kind: 'parallel', point: [0, 0, 0], z: [0, 1, 0] }), null);
    assert.equal(freedomOf([top, { kind: 'parallel', point: [0, 0, 0], z: [0, 1, 0] }], [], 20).ways, 2);
});

test('the joint is where the ties are', () => {
    const { joint } = freedomOf([pin, top], [], 20);
    assert.ok(near(joint.origin.slice(0, 2), [3, 2]));
    assert.ok(Math.abs(Math.abs(joint.z[2]) - 1) < 1e-9);
    const slot = freedomOf([top, { kind: 'along', point: [1, 7, 5], z: [0, 0, 1], across: [0, 1, 0] }], [], 20).joint;
    assert.ok(Math.abs(slot.origin[1] - 7) < 1e-6 && Math.abs(Math.abs(slot.x[0]) - 1) < 1e-9);
});

test('a tie that is no usual joint is one of its own', () => {
    const along = { kind: 'along', point: [1, 7, 5], z: [0, 0, 1], across: [0, 1, 0] };
    const { joint, ways } = freedomOf([along], [], 20);
    assert.deepEqual([joint.type, joint.x, joint.origin, ways], ['along', [0, 1, 0], [1, 7, 5], 4]);
    assert.equal(typeOf({ kind: 'parallel', point: [0, 0, 0], z: [0, 1, 0] }), 'parallel');
    assert.equal(typeOf({ kind: 'angle', point: [0, 0, 0], z: [1, 0, 0], across: [0, 1, 0] }), null);
});

test('a joint and a tie are taken together', () => {
    const slider = { type: 'slider', origin: [1, 1, 1], x: [0, 1, 0], z: [1, 0, 0] };
    assert.equal(freedomOf([side], [slider], 20).ways, 0);
    assert.equal(freedomOf([top], [slider], 20).ways, 1);
});
