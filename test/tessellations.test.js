// The parts of SolidWorks assemblies, from files made up here.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMechanism } from '../src/assembly/mechanism.js';
import { ready } from '../src/index.js';
import { readSolidWorksFile } from '../src/formats/solidworks/part.js';
import { displayLists, marked, mateList, solidworksFile, tessellations } from './files.js';

await ready();
const round = (values) => [...values].map((v) => Math.round(v * 1e4) / 1e4 || 0);
const bolt = [[0, 0, 0], [0.01, 0, 0], [0, 0.02, 0]];
const washer = [[0, 0, 0], [0.03, 0, 0], [0, 0.03, 0]];
const at = (x) => `1 0 0 0 0 1 0 0 0 0 1 0 ${x} 0 0 1`;
// Each of `parts` is { name, number, place, faces, like, hidden }, where `like`
// is which of them it has the mesh of.
function assembly(parts, lists = null) {
    const names = parts.map(({ name, number }) => `${name}-${number}@Assem1`);
    const files = [...new Set(parts.map(({ name }) => name))];
    return solidworksFile({
        'swXmlContents/COMPINSTANCETREE': [
            ...files.map((name, k) => `<swFile id="${k}" swPath="C:\\made\\${name}.SLDPRT"/><swModel id="m${k}" swFileRef="${k}"/>`),
            ...parts.map(({ name, number, place, hidden, suppressed }) => `<swReference swName="${name}" swReferenceNumber="${number}" swModelRef="m${files.indexOf(name)}" swTransform="${place}" swHidden="${hidden ? 'YES' : 'NO'}" swSuppressed="${suppressed ? 'YES' : 'NO'}"/>`),
        ].join(''),
        ...tessellations(parts.map(({ faces, like }, k) => ({ name: names[k], faces, like }))),
        ...(lists ? { 'Contents/DisplayLists': lists(names) } : {}),
    }).buffer;
}
const bodies = (design) => design.components.slice(1).map((component) => component.bodies[0]);

test('every component of a part used more than once is drawn, each in its own place', async () => {
    const design = await readSolidWorksFile(assembly([
        { name: 'Bolt', number: 1, place: at(0.05), faces: [bolt] },
        { name: 'Washer', number: 1, place: at(0), faces: [washer] },
        // Turned a quarter about Z.
        { name: 'Bolt', number: 2, place: '0 1 0 0 -1 0 0 0 0 0 1 0 0 0.07 0 1', like: 0 },
        { name: 'Bolt', number: 4, place: at(-0.05), like: 0, hidden: true },
        { name: 'Washer', number: 2, place: at(0.1), like: 1 },
    ]));
    assert.deepEqual(bodies(design).map((body) => round(body.triangles)), [
        [5, 0, 0, 6, 0, 0, 5, 2, 0], [0, 0, 0, 3, 0, 0, 0, 3, 0], [0, 7, 0, 0, 8, 0, -2, 7, 0], [-5, 0, 0, -4, 0, 0, -5, 2, 0], [10, 0, 0, 13, 0, 0, 10, 3, 0],
    ]);
    assert.deepEqual(design.components.slice(1).map(({ label, hidden }) => [label, hidden]), [['Bolt<1>', []], ['Washer<1>', []], ['Bolt<2>', []], ['Bolt<4>', []], ['Washer<2>', []]]);
    assert.deepEqual(bodies(design).map((body) => Boolean(body.hidden)), [false, false, false, true, false]);
    // They share one mesh, for a viewer to draw again.
    const [first, other, second, third, last] = bodies(design);
    assert.deepEqual([first, second, third, other, last].map((body) => body.copy?.of), [undefined, first, first, undefined, other]);
});

test('one that is mirrored has a mesh of its own, and one that stands in for a suppressed one too', async () => {
    const mirrored = await readSolidWorksFile(assembly([
        { name: 'Bolt', number: 1, place: '-1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1', faces: [bolt] },
        { name: 'Bolt', number: 2, place: at(0.05), like: 0 },
        { name: 'Bolt', number: 3, place: at(0.06), like: 0 },
    ]));
    const [first, second, third] = bodies(mirrored);
    assert.deepEqual([first, second, third].map((body) => round(body.triangles)), [[0, 0, 0, -1, 0, 0, 0, 2, 0], [5, 0, 0, 6, 0, 0, 5, 2, 0], [6, 0, 0, 7, 0, 0, 6, 2, 0]]);
    assert.deepEqual([first.copy, second.copy, third.copy.of], [undefined, undefined, second]);

    const suppressed = await readSolidWorksFile(assembly([
        { name: 'Bolt', number: 1, place: at(0), faces: [bolt], suppressed: true },
        { name: 'Bolt', number: 2, place: at(0.05), like: 0 },
    ]));
    assert.deepEqual(bodies(suppressed).map((body) => round(body.triangles)), [[5, 0, 0, 6, 0, 0, 5, 2, 0]]);
});

test('a component with the mesh of another looks like that one, unless it has an appearance of its own', async () => {
    const appearance = (name) => [...`C:\\${name}.p2m`].flatMap((c) => [c.charCodeAt(0), 0]);
    const design = await readSolidWorksFile(assembly([
        { name: 'Bolt', number: 1, place: at(0), faces: [bolt] },
        { name: 'Bolt', number: 2, place: at(0.05), like: 0 },
        { name: 'Bolt', number: 3, place: at(0.1), like: 0 },
    ], (names) => Uint8Array.from([
        ...marked(names[0]), ...appearance('polished brass'), 0, 0, 0, 0, ...marked(names[1]), 0, 0, 0, 0, ...marked(names[2]), ...appearance('red plastic'), 0, 0, 0, 0,
    ])));
    const [first, second, third] = bodies(design).map((body) => body.color);
    assert.ok(first);
    assert.deepEqual(second, first);
    assert.notDeepEqual(third, first);
});

test('a component whose mesh is nowhere is named, and the rest is drawn', async () => {
    const design = await readSolidWorksFile(assembly([
        { name: 'Bolt', number: 1, place: at(0), faces: [bolt] },
        { name: 'Washer', number: 1, place: at(0) },
    ]));
    assert.deepEqual(design.components.slice(1).map(({ bodies: drawn, hidden }) => [drawn.length, hidden]), [[1, []], [0, ['Washer']]]);
});

test('a part file is read once however many components are of it', async () => {
    let reads = 0;
    const file = solidworksFile({ 'Contents/DisplayLists': displayLists([bolt]) }).buffer;
    const design = await readSolidWorksFile(assembly([
        { name: 'Bolt', number: 1, place: at(0), faces: [bolt] },
        { name: 'Bolt', number: 2, place: at(0.05), like: 0 },
    ]), { part: async () => { reads++; return file; } });
    assert.deepEqual([reads, bodies(design).filter(Boolean).length], [1, 2]);
});

// A model as the XML has it, with what is in it: [name, number, model, place, attributes].
const model = (id, within = []) => `<swModel id="${id}" swName="${id}">${within.map(([name, number, of, place, more = '']) => `<swReference swName="${name}" swReferenceNumber="${number}" swModelRef="${of}" swTransform="${place}" ${more}/>`).join('')}</swModel>`;
const configurations = (...shown) => shown.map(([of, recent]) => `<swConfiguration swName="${of}" swMostRecentConfiguration="${recent ? 'YES' : 'NO'}" swModelRef="${of}"/>`).join('');
// Two of a hinge with two bolts in it, one of the hinges turned a quarter about Z.
const hinges = (more = {}) => solidworksFile({
    'swXmlContents/COMPINSTANCETREE': [
        model('bolt'), model('hinge', [['Bolt', 1, 'bolt', at(0)], ['Bolt', 2, 'bolt', at(0.01)]]),
        model('open', [['Hinge', 1, 'hinge', at(0.9)]]),
        model('shut', [['Hinge', 1, 'hinge', at(0.1)], ['Hinge', 2, 'hinge', '0 1 0 0 -1 0 0 0 0 0 1 0 0 0.2 0 1', more.second], ['Bolt', 1, 'bolt', at(0.5)]]),
        configurations(['open', false], ['shut', true]),
    ].join(''),
    ...tessellations([
        { name: 'Hinge-1@Door/Bolt-1@Hinge', faces: [bolt] }, { name: 'Hinge-1@Door/Bolt-2@Hinge', like: 0 },
        { name: 'Hinge-2@Door/Bolt-1@Hinge', like: 0 }, { name: 'Hinge-2@Door/Bolt-2@Hinge', like: 0 }, { name: 'Bolt-1@Door', like: 0 },
    ]),
    ...more.sections,
}).buffer;

test('the parts of a sub-assembly are where it is, each time it is used, in the configuration shown', async () => {
    const { components, carried } = await readSolidWorksFile(hinges());
    assert.deepEqual(components.slice(1).map(({ label, parent, bodies: drawn, hidden }) => [label, parent, drawn.map((body) => round(body.triangles)), hidden]), [
        ['Hinge<1>', undefined, [], []],
        ['Bolt<1>', 1, [[10, 0, 0, 11, 0, 0, 10, 2, 0]], []],
        ['Bolt<2>', 1, [[11, 0, 0, 12, 0, 0, 11, 2, 0]], []],
        ['Hinge<2>', undefined, [], []],
        ['Bolt<1>', 4, [[0, 20, 0, 0, 21, 0, -2, 20, 0]], []],
        ['Bolt<2>', 4, [[0, 21, 0, 0, 22, 0, -2, 21, 0]], []],
        ['Bolt<1>', undefined, [[50, 0, 0, 51, 0, 0, 50, 2, 0]], []],
    ]);
    assert.equal(carried, undefined);
});

test('a hidden sub-assembly starts switched off, and a suppressed one is left out', async () => {
    const hidden = await readSolidWorksFile(hinges({ second: 'swHidden="YES"' }));
    assert.deepEqual(hidden.components.map(({ off }) => Boolean(off)), [false, false, false, false, true, false, false, false]);
    const suppressed = await readSolidWorksFile(hinges({ second: 'swSuppressed="YES"' }));
    assert.deepEqual(suppressed.components.slice(1).map(({ label }) => label), ['Hinge<1>', 'Bolt<1>', 'Bolt<2>', 'Bolt<1>']);
});

test('the parts of a sub-assembly move with it', async () => {
    const design = await readSolidWorksFile(hinges({ sections: { 'Contents/Config-0-MatesList': mateList([
        { name: 'Concentric1', a: { name: 'Hinge-1', offset: [0.1, 0, 0] }, b: { name: 'Hinge-2', turn: [0, 1, 0, -1, 0, 0, 0, 0, 1], offset: [0, 0.2, 0] }, point: [0, 0, 0], direction: [0, 0, 1], radius: 0.01 },
    ]) } }));
    assert.deepEqual(design.joints.map(({ a, b, type }) => [a, b, type]), [[1, 4, 'cylindrical']]);
    const mechanism = createMechanism(design);
    assert.deepEqual(mechanism.clusterOf(6).components, [4, 5, 6]);
    assert.equal(mechanism.clusterOf(2).locked, true);
});

test('an assembly said to be in itself is refused', async () => {
    const round = solidworksFile({
        'swXmlContents/COMPINSTANCETREE': `${model('one', [['One', 1, 'one', at(0)], ['One', 2, 'one', at(0)]])}${configurations(['one', true])}`,
        ...tessellations([{ name: 'One-1@One', faces: [bolt] }]),
    }).buffer;
    await assert.rejects(readSolidWorksFile(round), /more parts than this preview can draw/);
});
