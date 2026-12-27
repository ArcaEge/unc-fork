// A Fusion design's timeline, and whose each step is.

import assert from 'node:assert/strict';
import test from 'node:test';
import { describeSteps } from '../src/core/steps.js';
import { ownersOf } from '../src/formats/fusion/rollback.js';
import { readTimeline } from '../src/formats/fusion/timeline.js';

// A segment with these steps' records, each { name, number, id, previous,
// version }, and where each starts.
function segment(steps) {
    const bytes = [];
    const u32 = (value) => { for (let k = 0; k < 4; k++) bytes.push((value >>> (8 * k)) & 255); };
    const gap = (n) => { for (let k = 0; k < n; k++) bytes.push(0); };
    gap(8);
    steps.forEach(({ name, number, id = -1, previous = -1, version, again = version }, k) => {
        u32(id);
        u32(name.length);
        for (const letter of name) bytes.push(letter.charCodeAt(0), 0);
        u32(number);
        gap(15);
        bytes.push(1);
        u32(1000 + k * 10);
        gap(7);
        u32(previous);
        u32(version);
        bytes.push(...new Uint8Array(Float64Array.of(0.01).buffer));
        u32(again);
        bytes.push(1);
        gap(100);
    });
    return Uint8Array.from(bytes);
}

test('reads the steps an older Fusion saved with those of the newest', () => {
    const steps = readTimeline(segment([
        { name: 'Sketch', number: 1, version: 0xfc },
        { name: 'Extrude', number: 1, id: 5, previous: 2, version: 0xfc },
        { name: 'Sketch', number: 2, version: 0x101 },
        { name: 'Extrude', number: 2, id: 9, previous: 5, version: 0x104, again: 0x101 },
        { name: 'Fillet', number: 1, id: 12, previous: 9, version: 0x104 },
        { name: 'Sketch', number: 3, version: 0x104 },
        // Not a step: no version is this high.
        { name: 'Extrude', number: 7, id: 20, previous: 12, version: 0x4000 },
    ]));
    assert.deepEqual(steps.map((step) => [step.name, step.id, step.copied]), [
        ['Sketch1', -1, false], ['Extrude1', 5, false], ['Sketch2', -1, false], ['Extrude2', 9, false], ['Fillet1', 12, false], ['Sketch3', -1, false],
    ]);
});

test('a sketch older than every step, in a component, came with it', () => {
    const bytes = segment([
        { name: 'Sketch', number: 1, version: 0x104 },
        { name: 'Extrude', number: 1, id: 5, previous: 2, version: 0x104 },
        { name: 'Sketch', number: 1, version: 0x101 },
    ]);
    assert.deepEqual(readTimeline(bytes, [0]).map((step) => step.copied), [false, false, true]);
    assert.deepEqual(readTimeline(bytes, []).map((step) => step.copied), [false, false, false]);
});

test('a step is of the component whose last step came before it', () => {
    const step = (id, previous, at) => ({ id, previous, at });
    const states = [[2, 3, 4, 9], [2, 3, 4], [2, 3, 7], null];
    const sections = [0, 100, 200, 300];
    const timeline = [
        step(3, 2, 110), step(3, 2, 210), step(-1, -1, 220),
        // The root's, though written after the components'.
        step(3, 2, 230),
        // Edited after all of them were made.
        step(7, 3, 400), step(4, 3, 410), step(4, 3, 420), step(9, 4, 430),
        step(50, 9, 440),
    ];
    assert.deepEqual(ownersOf(timeline, states, sections), [1, 2, -1, 0, 2, 1, 0, 0, -1]);
});

test("a construction plane's distance doesn't make it an extrude", () => {
    const parameters = () => [{ role: 'AlongDistance', name: 'd1', expression: '9 mm' }];
    const [plane, extrude] = describeSteps([{ name: 'WorkPlane1', parameters: parameters() }, { name: 'Extrude1', parameters: parameters() }]);
    assert.deepEqual([plane.kind, plane.settings, plane.parameters[0].label], ['plane', [], 'Distance']);
    assert.deepEqual(extrude.settings.map(([label]) => label), ['Type', 'Start', 'Direction', 'Extent']);
});
