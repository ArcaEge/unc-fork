// SolidWorks mates, from a list made up here.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jointsOf, readMates } from '../src/formats/solidworks/mates.js';
import { mateList } from './files.js';

const turn = [0, 1, 0, -1, 0, 0, 0, 0, 1];
const pin = { point: [0.01, 0.02, 0.03], direction: [0, 0, 1] };

for (const [says, a, b] of [
    ['both components are turned', { name: 'base-1', turn, offset: [0.1, 0, 0] }, { name: 'pin-1', turn, offset: [0, 0.2, 0] }],
    ['neither component is turned', { name: 'base-1', offset: [0, 0, 0] }, { name: 'pin-1', offset: [0, 0.2, 0] }],
    ['only the second component is turned', { name: 'base-1', offset: [0.1, 0, 0] }, { name: 'pin-1', turn, offset: [0, 0.2, 0] }],
]) {
    test(`a mate has the geometry between its two components when ${says}`, () => {
        const mates = readMates(mateList([
            { name: 'Concentric1', a, b, ...pin, radius: 0.005 },
            { name: 'Coincident2', a, b, ...pin },
        ]));
        assert.deepEqual(mates.map(({ name, a: from, b: to, point, direction, radius }) => ({ name, from, to, point, direction, radius })), [
            { name: 'Concentric1', from: 'base-1', to: 'pin-1', ...pin, radius: 0.005 },
            { name: 'Coincident2', from: 'base-1', to: 'pin-1', ...pin, radius: null },
        ]);
        assert.deepEqual(jointsOf(mates).map(({ type }) => type), ['revolute']);
    });
}
