// SolidWorks' sketches, from files made up here.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSolidWorksFile } from '../src/formats/solidworks/part.js';
import { readSketches } from '../src/formats/solidworks/sketches.js';
import { ready } from '../src/kernels/module.js';
import { displayLists, marked, resolvedFeatures, sketchCurve as is, solidworksFile } from './files.js';

await ready();

const read = (features, options) => readSketches(resolvedFeatures(features, options), features.map(({ id, name, points }) => ({ id, name, sketch: Boolean(points) })), features);
const round = (values, digits = 4) => Array.from(values, (v) => Number(v.toFixed(digits)) + 0);
// The corners of a sketch's curves in turn, each once.
const corners = ({ lines, lineStarts }) => Array.from(lineStarts, (start, k) => {
    const part = Array.from(lines.slice(start * 6, (lineStarts[k + 1] ?? lines.length / 6) * 6));
    return [part.slice(0, 3), ...Array.from({ length: part.length / 6 }, (_, i) => part.slice(i * 6 + 3, i * 6 + 6))].map((point) => round(point));
});
const sketch = (points, curves, plane) => ({ id: 30, name: 'Sketch1', points, curves, plane });
const only = (points, curve, plane, options) => { const [found] = read([sketch(points, [curve], plane)], options); return { ...found, curve: corners(found)[0] }; };

test('a SolidWorks sketch has its lines, in centimetres', () => {
    const square = [[0, 0], [0.02, 0], [0.02, 0.01], [0, 0.01]];
    const found = read([
        { id: 2, name: 'Front Plane' },
        sketch(square, square.map((_, k) => ({ a: k, b: (k + 1) % 4, kind: is.line() }))),
        { id: 40, name: 'Boss-Extrude1' },
        { ...sketch([[0, 0], [0.05, 0.05]], [{ a: 0, b: 1, kind: is.line() }]), id: 45, name: 'Sketch2' },
    ]);
    assert.deepEqual(found.map(({ name, missing }) => [name, missing]), [['Sketch1', 0], ['Sketch2', 0]]);
    assert.deepEqual(corners(found[0]), [[[0, 0, 0], [2, 0, 0]], [[2, 0, 0], [2, 1, 0]], [[2, 1, 0], [0, 1, 0]], [[0, 1, 0], [0, 0, 0]]]);
    assert.deepEqual(corners(found[1]), [[[0, 0, 0], [5, 5, 0]]]);
});

test('files from before SolidWorks 2018 have a shorter record', () => {
    assert.deepEqual(only([[0, 0], [0.03, 0.01]], { a: 0, b: 1, kind: is.line() }, {}, { old: true }).curve, [[0, 0, 0], [3, 1, 0]]);
});

test('an arc turns the way it says, and one end for both is a circle', () => {
    const points = [[0.01, 0], [0, 0.01], [0, 0]];
    const middle = (curve) => curve[(curve.length - 1) / 2];
    const quarter = only(points, { a: 0, b: 1, kind: is.arc(2) }).curve;
    assert.deepEqual([quarter[0], middle(quarter), quarter.at(-1)], [[1, 0, 0], [0.7071, 0.7071, 0], [0, 1, 0]]);
    const rest = only(points, { a: 0, b: 1, kind: is.arc(2, -1) }).curve;
    assert.deepEqual([rest[0], middle(rest), rest.at(-1)], [[1, 0, 0], [-0.7071, -0.7071, 0], [0, 1, 0]]);
    const circle = only(points, { a: 0, b: 0, kind: is.arc(2) }).curve;
    assert.deepEqual([circle[0], middle(circle), circle.at(-1)], [[1, 0, 0], [-1, 0, 0], [1, 0, 0]]);
});

test('an ellipse and a parabola go through their points', () => {
    // 2 cm by 1 cm, its axes' ends in order round it.
    const oval = only([[0, 0], [0.02, 0], [0, 0.01], [-0.02, 0], [0, -0.01]], { a: 1, b: 2, kind: is.ellipse(0, [1, 2, 3, 4]) }).curve;
    assert.deepEqual([oval[0], oval.at(-1)], [[2, 0, 0], [0, 1, 0]]);
    for (const [x, y] of oval) assert.ok(Math.abs((x / 2) ** 2 + y ** 2 - 1) < 1e-3 && x >= 0 && y >= 0);
    // x² = 4 y, in centimetres.
    const bowl = only([[-0.02, 0.01], [0.04, 0.04], [0, 0.01], [0, 0]], { a: 0, b: 1, kind: is.parabola(2, 3) }).curve;
    assert.deepEqual([bowl[0], bowl.at(-1)], [[-2, 1, 0], [4, 4, 0]]);
    for (const [x, y] of bowl) assert.ok(Math.abs(x * x - 4 * y) < 2e-3);
});

test('a spline is drawn when it goes through the points it is said to', () => {
    // A Bézier curve, whose middle is a quarter of the sum of 1, 3, 3 and 1 of its poles over 8.
    const poles = [[0, 0, 0], [0.01, 0.04, 0], [0.03, 0.04, 0], [0.04, 0, 0]];
    const points = [[0, 0], [0.02, 0.03], [0.04, 0]];
    const kind = is.spline(3, [0, 1, 2], [0, 0, 0, 0, 1, 1, 1, 1], poles);
    const { curve, missing } = only(points, { a: 0, b: 2, kind });
    assert.equal(missing, 0);
    assert.deepEqual([curve[0], curve[(curve.length - 1) / 2], curve.at(-1)], [[0, 0, 0], [2, 3, 0], [4, 0, 0]]);
    const other = read([sketch([[0, 0], [0.02, 0.01], [0.04, 0]], [{ a: 0, b: 2, kind }])])[0];
    assert.deepEqual([other.lines.length, other.missing], [0, 1]);
});

test('a sketch is put where its plane is', () => {
    // Rows that take the sketch's x, y and z to y, z and x.
    const turn = [0, 0, 1, 1, 0, 0, 0, 1, 0];
    const line = { a: 0, b: 1, kind: is.line() };
    const points = [[0, 0], [0.01, 0.02]];
    assert.deepEqual(only(points, line, { turn, offset: [0, 0, -0.03] }).curve, [[3, 0, 0], [3, 1, 2]]);
    // On a face, whose own frame comes after.
    assert.deepEqual(only(points, line, { offset: [0.01, 0, 0], face: { turn } }).curve, [[-1, 0, 0], [0, 2, 0]]);
});

test('construction lines, helpers and slots are left out, and projected edges', () => {
    const line = (a, b, rest) => ({ a, b, kind: is.line(), ...rest });
    const outside = new Uint8Array([0xc5, 0x80, ...new Uint8Array(30)]);
    const [found] = read([sketch([[0, 0], [0.01, 0], [0.01, 0.01]], [line(0, 1), line(1, 2, { flags: 12 }), line(0, 2, { flags: 5 }), line(0, 2, { outside }), { body: is.slot() }])]);
    assert.deepEqual([corners(found), found.missing], [[[[0, 0, 0], [1, 0, 0]]], 0]);
});

test('a curve that does not add up is counted, not drawn', () => {
    // The ends are not as far from the centre as each other; the centre isn't there.
    const [found] = read([sketch([[0.01, 0], [0, 0.02], [0, 0]], [{ a: 0, b: 1, kind: is.arc(2) }, { a: 0, b: 1, kind: is.arc(9) }, { a: 0, b: 1, kind: is.line() }])]);
    assert.deepEqual([corners(found), found.missing], [[[[1, 0, 0], [0, 2, 0]]], 2]);
});

test('a sketch that several features use is there under each name', () => {
    const features = [sketch([[0, 0], [0.01, 0]], [{ a: 0, b: 1, kind: is.line() }])];
    const list = [{ id: 30, name: 'Sketch1', sketch: true }, { id: 50, name: 'Sketch1<2>', sketch: true }];
    assert.deepEqual(readSketches(resolvedFeatures(features), list, list).map(({ id, name, lines }) => [id, name, lines.length]), [[30, 'Sketch1', 6], [50, 'Sketch1<2>', 6]]);
});

test('bytes cut short or changed give no sketch, not an error', () => {
    const features = [sketch([[0.01, 0], [0, 0.01], [0, 0]], [{ a: 0, b: 1, kind: is.arc(2) }, { a: 0, b: 1, kind: is.line() }])];
    const whole = resolvedFeatures(features);
    const list = [{ id: 30, name: 'Sketch1', sketch: true }];
    for (let length = 0; length < whole.length; length += 7) assert.ok(Array.isArray(readSketches(whole.slice(0, length), list, list)));
    for (let at = 0; at < whole.length; at += 5) {
        const changed = whole.slice();
        changed[at] ^= 0xff;
        for (const { lines } of readSketches(changed, list, list)) assert.ok(lines.every(Number.isFinite));
    }
});

const part = (features) => solidworksFile({
    'Contents/DisplayLists': displayLists([[[0, 0, 0], [0.01, 0, 0], [0, 0.01, 0]]]),
    'Contents/Config-0-ResolvedFeatures': resolvedFeatures(features),
    'swXmlContents/KeyWords': `<Keywords Name="Bracket"><Configuration id="0" Name="Default"/>${features.map(({ id, name }) => `<Sketch id="${id}" Name="${name.replace(/&/g, '&amp;')}"/>`).join('')}</Keywords>`,
}).buffer;

test('a part opens with its sketches, and says what is missing of one', async () => {
    const points = [[0.01, 0], [0, 0.02], [0, 0]];
    const design = await readSolidWorksFile(part([
        sketch(points, [{ a: 0, b: 1, kind: is.line() }]),
        { ...sketch(points, [{ a: 0, b: 1, kind: is.arc(2) }, { a: 0, b: 1, kind: is.line() }]), id: 31, name: 'Slots & holes' },
    ]));
    assert.deepEqual(design.components[0].sketches.map(({ name, lines }) => [name, round(lines)]), [
        ['Sketch1', [1, 0, 0, 0, 2, 0]], ['Slots & holes', [1, 0, 0, 0, 2, 0]],
    ]);
    assert.deepEqual(design.timeline.map(({ name, settings }) => [name, settings]), [['Sketch1', []], ['Slots & holes', [['Not drawn', '1 curve']]]]);
});

test("an assembly has its parts' sketches where the parts are, and its own", async () => {
    const line = { ...sketch([[0, 0], [0.01, 0]], [{ a: 0, b: 1, kind: is.line() }]) };
    const face = displayLists([[[0, 0, 0], [0.01, 0, 0], [0, 0.01, 0]]]);
    const id = [9, 8, 7, 6, 5, 4, 3, 2];
    // Turned a quarter about Z and moved 5 cm along X.
    const place = '0 1 0 0 -1 0 0 0 0 0 1 0 0.05 0 0 1';
    const assembly = solidworksFile({
        'swXmlContents/COMPINSTANCETREE': `<swFile id="1" swPath="C:\\made\\Nut &amp; bolt.SLDPRT"/><swModel id="2" swFileRef="1"/><swReference swName="Nut &amp; bolt" swReferenceNumber="1" swModelRef="2" swTransform="${place}"/>`,
        'FaceTessellations/Directory': Uint8Array.from([...marked('Nut & bolt-1@Assem1'), ...id, ...marked('000-000-001')]),
        'FaceTessellations/000-000-001': Uint8Array.from([...new Uint8Array(8), ...id, ...face]),
        'Contents/Config-0-ResolvedFeatures': resolvedFeatures([line]),
        'swXmlContents/KeyWords': '<Keywords Name="Assem1"><Sketch id="30" Name="Sketch1"/></Keywords>',
    });
    const design = await readSolidWorksFile(assembly.buffer, { part: async (file) => (file === 'Nut & bolt.SLDPRT' ? part([line, { ...line, id: 31, name: 'Sketch2' }]) : null) });
    assert.deepEqual(design.components.map(({ sketches }) => sketches.map(({ name, lines }) => [name, round(lines)])), [
        [['Sketch1', [0, 0, 0, 1, 0, 0]]],
        [['Sketch1 (Nut & bolt<1>)', [5, 0, 0, 5, 1, 0]], ['Sketch2', [5, 0, 0, 5, 1, 0]]],
    ]);
});
