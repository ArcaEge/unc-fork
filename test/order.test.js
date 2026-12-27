// The timeline a Fusion design lists, and when each of its parts comes in.

import assert from 'node:assert/strict';
import test from 'node:test';
import { designEntries } from '../src/formats/fusion/bytes.js';
import { readShapes } from '../src/formats/fusion/components.js';
import { placeInTimeline, placeReferences } from '../src/formats/fusion/design.js';
import { withHistory } from '../src/formats/fusion/rollback.js';
import { attachParameters, inOrder, readParameters, readTimeline } from '../src/formats/fusion/timeline.js';
import { zipOf } from './files.js';

// Writes made-up records as a design's segment has them.
function writer() {
    const bytes = [0, 0, 0, 0, 0, 0, 0, 0];
    const w = {
        bytes,
        u32(value) { for (let k = 0; k < 4; k++) bytes.push((value >>> (8 * k)) & 255); return w; },
        gap(n) { for (let k = 0; k < n; k++) bytes.push(0); return w; },
        text(value) { w.u32(value.length); for (const letter of value) bytes.push(letter.charCodeAt(0), 0); return w; },
        // A record: its class and its id.
        record(digits, id) { w.u32(3); for (const digit of digits) bytes.push(digit.charCodeAt(0)); return w.u32(id); },
        ids(list, spare) { for (const id of list) { bytes.push(1); w.u32(id).gap(spare); } return w; },
        feature(name, number, id = -1, previous = -1) {
            w.u32(id).text(name).u32(number).gap(15); bytes.push(1);
            w.u32(1000 + number).gap(7).u32(previous).u32(0x104);
            bytes.push(...new Uint8Array(Float64Array.of(0.01).buffer));
            w.u32(0x104); bytes.push(1);
            return w.gap(100);
        },
        // A parameter and its expression, two records that link to each other.
        // The first names the step's record.
        parameter(id, step, expression, role, name) {
            w.record('430', id).gap(4 + 4); bytes.push(1);
            w.u32(1).ids([step], 6).gap(13).ids([id + 1], 6).gap(60);
            w.record('431', id + 1).gap(4 + 24).ids([id], 6);
            return w.text(expression).gap(10).text(role).text('').text('mm').text(name).gap(60);
        },
        done: () => Uint8Array.from(bytes),
    };
    return w;
}

const names = (steps) => steps.map((step) => step.name ?? step.command);

test("a design's own list of its steps puts them in order, and leaves out the parts of others", () => {
    const w = writer();
    w.record('410', 70).gap(40).feature('Extrude', 1, 5, 2);
    w.record('411', 40).gap(40).feature('Sketch', 1);
    // A paste, and the base feature that is only part of it.
    w.record('412', 90).gap(40).feature('CutPaste', 1);
    w.record('413', 91).gap(40).feature('Base Feature', 1);
    w.record('414', 95).gap(30).text('RemoveBody').gap(6).text('RemoveBody-Body15').gap(60);
    // A group of two of them, which is no step.
    w.record('415', 97).gap(19).u32(2).ids([40, 70], 6).gap(60);
    // The list: how many, and their ids.
    w.record('299', 12).gap(21).u32(5).ids([40, 70, 97, 90, 95], 6).gap(200);
    const segment = w.done();
    const features = readTimeline(segment, []);
    assert.deepEqual(names(features), ['Extrude1', 'Sketch1', 'CutPaste1', 'Base Feature1']);
    const steps = inOrder(segment, features);
    assert.deepEqual(names(steps), ['Sketch1', 'Extrude1', 'CutPaste1', 'RemoveBody-Body15']);
    // What was made for each has an id after the step before it was given.
    assert.deepEqual(steps.map((step) => step.makes), [[0, 40], [40, 70], [70, 90], [90, 95]]);
});

test('a parameter goes to the step it names, wherever it is written', () => {
    const w = writer();
    // This one isn't on the list.
    w.record('411', 99).gap(40).feature('Fillet', 1, 7, 5);
    w.record('410', 40).gap(40).feature('Sketch', 1);
    w.record('411', 70).gap(40).feature('Extrude', 1, 5, 2);
    w.record('412', 90).gap(40).feature('Assemble', 1, 8, 5);
    // One with no name.
    w.record('414', 95).gap(30).text('MirrorComponent').gap(60);
    w.record('299', 12).gap(21).u32(4).ids([40, 70, 90, 95], 6).gap(200);
    w.parameter(200, 90, '30 deg', 'alignAngle', 'd4');
    w.parameter(210, 40, '4 mm', 'Linear Dimension-1', 'd1');
    w.parameter(220, 95, '2', 'countU', 'd5');
    w.parameter(230, 70, '9 mm', 'AlongDistance', 'd2');
    w.parameter(240, 99, '1 mm', 'Radius', 'd3');
    // It links to nothing that is there, so it goes by its place.
    w.parameter(250, 40, '7 mm', 'Linear Dimension-2', 'd6');
    const segment = w.done();
    const lost = segment.lastIndexOf(250);
    segment[lost] = 251;
    const parameters = readParameters(segment);
    assert.deepEqual(parameters.map(({ step }) => step), [90, 40, 95, 70, 99, undefined]);
    const steps = inOrder(segment, readTimeline(segment, []));
    attachParameters(segment, steps, parameters);
    assert.deepEqual(steps.map((step) => [step.name ?? step.command, step.parameters.map(({ name }) => name)]), [
        ['Sketch1', ['d1', 'd6']], ['Extrude1', ['d2']], ['Assemble1', ['d4']], ['MirrorComponent', ['d5']],
    ]);
});

test('a design with no such list keeps the order it is written in', () => {
    const segment = writer().record('410', 70).gap(40).feature('Extrude', 1, 5, 2).gap(200).done();
    assert.equal(inOrder(segment, readTimeline(segment, [])), null);
});

const body = (name, more) => ({ name, triangles: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), faceStarts: [0], ...more });
const step = (name, from, to, more) => ({ id: -1, previous: -1, name, makes: [from, to], parameters: [], ...more });

test('a part comes in with the step that made it, and never before what it is in', () => {
    const [frame, ball] = [{}, {}];
    const components = [
        { name: null, bodies: [], instance: undefined, parent: null },
        { name: 'Ball', component: ball, bodies: [], instance: 12, parent: 2 },
        { name: 'Frame', component: frame, bodies: [], instance: 25, parent: null },
        { name: 'Ball', component: ball, bodies: [], instance: '25/31', parent: 2 },
        { name: 'M3 screw', bodies: [], instance: undefined, parent: null },
    ];
    // Parents come first in a design.
    const order = [0, 2, 1, 3, 4];
    const design = {
        components: order.map((k) => ({ ...components[k], parent: components[k].parent === null ? null : order.indexOf(components[k].parent) })),
        links: [{ first: 4, occurrence: 39 }],
        timeline: [step(null, 0, 15), step('Sketch1', 15, 20), step(null, 20, 30), step(null, 30, 35), step('Screw1', 35, 40), step(null, 40, 50, { command: 'RemoveBody-Body15' }), step('RemoveInstance1', 50, 60)],
    };
    placeInTimeline(design);
    assert.deepEqual(design.since, [0, 3, 3, 4, 5]);
    assert.deepEqual(design.timeline.map(({ title, name }) => [title, name]), [
        ['New Component', 'Ball'], [undefined, 'Sketch1'], ['New Component', 'Frame'], ['Component Copy', 'Ball'],
        ['Insert Fastener', 'Screw1'], ['Remove Body', 'Body15'], ['Remove Component', 'RemoveInstance1'],
    ]);
});

test('steps have a name where nothing could be drawn', () => {
    const design = { components: null, timeline: [step('Sketch1', 0, 5), step(null, 5, 15), step(null, 15, 30, { command: 'RemoveBody' })] };
    placeInTimeline(design);
    assert.deepEqual(design.timeline.map(({ name }) => name), ['Sketch1', 'Unnamed step', 'RemoveBody']);
});

test('a part drawn from its exact shape goes by the occurrence it says it is', () => {
    const design = {
        components: [
            { name: null, bodies: [], parent: null, occurrence: null },
            { name: 'Frame', component: {}, bodies: [], parent: null, occurrence: 12 },
            { name: 'Rail', component: {}, bodies: [], parent: 1, occurrence: 25 },
            // A linked design, and a part in it with a number of its own there.
            { name: 'Pulley', bodies: [], parent: null, reference: true, occurrence: null },
            { name: 'Bearing', bodies: [], parent: 3, reference: true, occurrence: 12 },
        ],
        links: [{ first: 3, occurrence: 33 }],
        timeline: [step('Sketch1', 0, 5), step(null, 5, 15), step(null, 15, 30), step(null, 30, 40)],
    };
    placeInTimeline(design);
    assert.deepEqual(design.since, [0, 2, 3, 4, 4]);
});

test('rolled back, parts wait for their step, and one no step changes is as it ends up', async () => {
    const states = (list) => Object.assign(async (number) => (number === -Infinity ? [] : [body('Body1', { at: number })]), { states: list, ahead() {}, hidden: () => ({ bodies: [], refused: [] }) });
    const plate = {};
    const components = [
        { name: null, bodies: [], parent: null },
        { name: 'Plate', component: plate, bodies: [body('Body1')], instance: 5, parent: null },
        // One that came with its shape, and one with no history of it.
        { name: 'Motor', component: {}, bodies: [body('Body1')], instance: 15, parent: null },
        { name: 'Bearing', component: {}, bodies: [body('Body1')], instance: 25, parent: null },
    ];
    const design = {
        components, links: [], hiddenBodies: [], componentSections: [-1, 100, 200, 300],
        timeline: [step('Plate', 0, 8), step('Extrude1', 8, 10, { id: 3, previous: 2, at: 110 }), step('Motor', 10, 20), step('Fillet1', 20, 22, { id: 4, previous: 3, at: 120 }), step('Bearing', 22, 30)],
        componentHistories: Object.assign(async () => [null, states([3, 4]), states([9]), null], { size: 1, forget() {} }),
    };
    placeInTimeline(design);
    const rolled = withHistory(design);
    const shown = async (count) => {
        const { bodies, replaces } = await rolled.rollback(count);
        return components.flatMap(({ name, bodies: own }, k) => [
            ...own.filter((one) => !replaces(one)).map(() => `${name} finished`),
            ...bodies.filter(({ component }) => component === k).map(({ body: one }) => `${name} at ${one.at}`),
        ]);
    };
    assert.deepEqual(await shown(1), []);
    assert.deepEqual(await shown(2), ['Plate at 3']);
    assert.deepEqual(await shown(3), ['Plate at 3', 'Motor finished']);
    assert.deepEqual(await shown(4), ['Plate finished', 'Motor finished']);
    assert.deepEqual(await shown(5), ['Plate finished', 'Motor finished', 'Bearing finished']);
    rolled.dispose();
});

test("only the design's own folder is read, not a copy made for a simulation", () => {
    const own = 'FusionAssetName[Active]/FusionDesignSegmentType1/BulkStream.dat';
    const entries = new Map([['Manifest.dat', 1], ['Simulation Model/FusionDesignSegmentType1/BulkStream.dat', 2], [own, 3]]);
    assert.deepEqual([...designEntries(entries).keys()], ['Manifest.dat', own]);
    // One with no such folder is left as it is.
    const plain = new Map([['Design/BulkStream.dat', 1]]);
    assert.equal(designEntries(plain), plain);
});

test('a B-rep file is known by its number, with the bodies in it', () => {
    const name = 'BREP.00000000-0000-0000-0000-00000000000a.smbh';
    const w = writer().record('281', 77).gap(32);
    w.bytes.push(1); w.u32(501).gap(8); w.bytes.push(0, 0, 0); w.gap(0);
    const segment = w.gap(12).text(name).gap(60).done();
    const shape = readShapes(segment).get(77);
    assert.equal(shape.name, name);
    assert.equal(shape.bodies[0], 501);
});

test('a design that links to nothing opens, whatever stands where its links would be', async () => {
    for (const references of [{}, [], null, undefined, 'none']) {
        const root = zipOf({
            'RedirectionsStream.dat': new TextEncoder().encode(JSON.stringify({ designs: references, references })),
            'Asset[Active]/FusionDesignSegmentType1/BulkStream.dat': new Uint8Array(64),
        });
        const placed = await placeReferences({ components: [], linkPlaces: [] }, root, new Map(), new Map());
        assert.equal(placed.size, 0);
    }
});
