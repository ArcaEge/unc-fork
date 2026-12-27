// Where a Fusion design's components go, and what they are changed to there.
// (The files are made here.)

import assert from 'node:assert/strict';
import test from 'node:test';
import { listZip } from '../src/core/zip.js';
import { placeReferences, readDesign } from '../src/formats/fusion/design.js';
import { readScene } from '../src/formats/fusion/scene.js';
import { findBodies } from '../src/formats/fusion/undrawn.js';
import { zipOf } from './files.js';

const wide = (value) => [...new Uint8Array(Uint32Array.of(value.length).buffer), ...new Uint8Array(Uint16Array.from(value, (c) => c.charCodeAt(0)).buffer)];
const u32 = (...values) => [...new Uint8Array(Uint32Array.from(values).buffer)];
const big = (value) => u32(value).reverse();
const none = (count) => new Array(count).fill(0);
const at = (x) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
const OWN = 'AAAAAAAA-1111-4222-8333-444444444444';
const GIVEN = 'BBBBBBBB-1111-4222-8333-444444444444';

// One triangle in the packed meshes: points with normals, then its corners.
const packed = new Uint8Array([...new Uint8Array(Float32Array.of(0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1).buffer), ...u32(0, 1, 2)]);
let nodes = 0;
const node = () => wide((++nodes).toString(16).toUpperCase().padStart(16, '0'));
const body = (look) => [...wide('Face'), ...none(49), ...u32(7, 0, 0, 9, 9, 0, 3), ...none(8), ...(look ? [...wide('FProteinEffectAttribute'), ...none(5), ...wide(look)] : []), ...none(13), ...wide('Body'), ...none(8)];
const world = (id, content, own = node()) => [...wide('SingleNodeWorld'), ...none(4), ...own, ...none(8), ...content, ...big(id), ...none(9), ...wide('Component'), ...none(8)];
const again = (own) => [...wide('SingleNodeWorld'), ...none(4), ...own, ...wide('WorldSerializerEndMark'), ...none(8)];
const placed = (id, x) => [...wide('TransformAttribute'), ...none(5), ...new Uint8Array(Float32Array.from(at(x)).buffer), ...none(4), ...node(), ...big(id), ...none(9), ...wide('Instance'), ...none(8)];
const path = (...ids) => [...none(3), ...wide('PersistentPassiveNodePath'), ...none(4), ...node(), ...u32(ids.length), ...ids.flatMap((id) => [...u32(1, 0), ...big(id)]), ...none(20)];
const moved = (x, ...ids) => [...wide('OverrideTransformAttribute'), ...none(5), ...new Uint8Array(Float32Array.from(at(x)).buffer), ...path(...ids)];
const painted = (look, ...ids) => [...wide('FOverrideProteinEffectAttribute'), ...none(5), ...wide(look), ...path(...ids)];
const switched = (mask, ...ids) => [...wide('OverrideVisibilityAttribute'), ...u32(mask), ...path(...ids)];
// A design's root component (3) sits in an occurrence of its own (50).
const design = (content, ...overrides) => new Uint8Array([...world(3, content), ...placed(50, 0), ...none(4), ...overrides.flat(), ...none(16)]);
const scene = (bytes) => readScene(bytes, new Uint8Array(0), packed);
const xs = (components) => Object.fromEntries(components.map((component) => [component.instance, component.bodies[0]?.triangles[0]]));

test('what is moved inside one copy of a component stays put in the others', () => {
    const own = node();
    const part = [...world(20, body()), ...placed(21, 1)];
    const copies = [...world(10, part, own), ...placed(11, 100), ...again(own), ...placed(12, 200), ...again(own), ...placed(13, 300)];
    assert.deepEqual(xs(scene(design(copies)).filter((component) => component.bodies.length)), { 21: 101, '12/21': 201, '13/21': 301 });
    const changed = scene(design(copies, moved(150, 3, 11, 10, 21), moved(250, 3, 12, 10, 21))).filter((component) => component.bodies.length);
    assert.deepEqual(xs(changed), { 21: 150, '12/21': 250, '13/21': 301 });
});

test('what is inside something moved goes with it', () => {
    const inner = [...world(20, body()), ...placed(21, 1)];
    const outer = [...world(10, inner), ...placed(11, 100)];
    assert.deepEqual(xs(scene(design(outer, moved(40, 3, 11))).filter((component) => component.bodies.length)), { 21: 41 });
});

test('an occurrence gives its appearance to the bodies in it that have none', () => {
    const inner = [...world(20, body()), ...placed(21, 1), ...world(30, body(OWN)), ...placed(31, 2)];
    const looks = (...overrides) => Object.fromEntries(scene(design([...world(10, inner), ...placed(11, 0)], ...overrides)).filter((component) => component.bodies.length)
        .map((component) => [component.instance, component.bodies[0].appearance]));
    assert.deepEqual(looks(), { 21: null, 31: OWN });
    assert.deepEqual(looks(painted(`${GIVEN}${'_Post2015'.repeat(40)}`, 3, 11)), { 21: GIVEN, 31: OWN });
    // The nearest one's wins.
    assert.deepEqual(looks(painted(OWN, 3, 11), painted(GIVEN, 3, 11, 10, 21)), { 21: GIVEN, 31: OWN });
});

test('an occurrence switched off where it is used is off', () => {
    const parts = [...world(20, body()), ...placed(21, 1), ...world(30, body()), ...placed(31, 2)];
    const off = scene(design(parts, switched(0, 3, 21))).filter((component) => component.bodies.length).map((component) => [component.instance, component.off]);
    assert.deepEqual(off, [[21, true], [31, false]]);
});

test('a path that runs past the end of the scene is left alone', () => {
    const bytes = design([...world(20, body()), ...placed(21, 1)], moved(9, 3, 21));
    const cut = bytes.slice(0, -40);
    assert.deepEqual(xs(scene(cut).filter((component) => component.bodies.length)), { 21: 1 });
});

test("a mesh is read when only a text's record writes out its vertex format", () => {
    const line = Float32Array.of(1, 2, 0, 4, 6, 0);
    const text = [...wide('FTextNode'), ...none(9), ...wide('VertexFormat'), ...wide('Plain'), ...u32(1, 2, 0, 0, 0, 0, 0), ...none(20)];
    // A line strip, with its format by name alone, then where its points are.
    const curve = [...wide('SketchCurve'), ...none(9), ...wide('OgsSimpleMesh'), ...none(24), ...u32(3), ...none(3), ...wide('VertexFormat'), ...wide('Plain'), ...u32(0, 0, 0, line.byteLength), ...none(9)];
    const drawn = (before) => readScene(new Uint8Array([...before, ...curve, ...wide('Sketch3D'), ...none(20)]), new Uint8Array(line.buffer))[0].sketches.map(({ lines }) => lines && [...lines]);
    assert.deepEqual(drawn(text), [[...line]]);
    // (Nor does it stop at one that no record writes out.)
    assert.deepEqual(drawn([]), [null]);
});

// A sketch's curve as the scene keeps it: its box, then what it is.
const doubles = (...values) => [...new Uint8Array(Float64Array.from(values).buffer)];
const curveOf = (label, box, record) => [...wide('SketchCurve'), ...none(49), ...doubles(...box), 0, 1, ...wide(label), ...node(), ...record];
const sketchOf = (...parts) => readScene(new Uint8Array([...parts.flat(), ...wide('Sketch3D'), ...none(20)]), new Uint8Array(0))[0].sketches[0];
const near = (a, b) => assert.ok(a.every((v, k) => Math.abs(v - b[k]) < 1e-5), `${a} is not ${b}`);
// A quarter circle of radius 2 about (1, 1), from (3, 1) to (1, 3).
const quarter = curveOf('CircleArc<double>', [1, 1, 0, 3, 3, 0], [...u32(120), ...doubles(0, 1, 2, 1, 1, 0, 0, 0, 1, 0, Math.PI / 2, 3, 1, 0)]);

test('a sketch has the arcs that the scene keeps only as what they are', () => {
    const { lines, lineStarts } = sketchOf(quarter);
    assert.deepEqual([...lineStarts], [0]);
    near([...lines.slice(0, 3)], [3, 1, 0]);
    near([...lines.slice(-3)], [1, 3, 0]);
    for (let k = 0; k < lines.length; k += 3) assert.ok(Math.abs(Math.hypot(lines[k] - 1, lines[k + 1] - 1) - 2) < 1e-5);
});

test('a sketch has the ellipses and the splines that the scene keeps as what they are', () => {
    // Half an ellipse, 3 along x and 1 along y, from (3, 0) to (-3, 0).
    const half = sketchOf(curveOf('FEllipseArc<Precision>', [-3, 0, 0, 3, 1, 0], doubles(0, 0, 0, 1, 3, 0, 1, 0, 1, 0, 0, 0, Math.PI, 0, 0))).lines;
    near([...half.slice(0, 3)], [3, 0, 0]);
    near([...half.slice(-3)], [-3, 0, 0]);
    assert.ok(Math.max(...half) <= 3 && Math.abs(half[half.length / 2 + 1] - 1) < 1e-3);
    // A quarter of the circle of radius 1, as a spline with weights.
    const w = Math.SQRT1_2;
    const spline = (weights) => [...u32(2, 3), ...doubles(1, 0, 0, 1, 1, 0, 0, 1, 0), ...u32(6), ...doubles(0, 0, 0, 1, 1, 1), ...(weights ? [1, 1, ...doubles(...weights)] : [0, 0]), ...doubles(1e-9), ...u32(120), ...doubles(0, 1)];
    const round = sketchOf(curveOf('FNurbsCurve<Precision>', [0, 0, 0, 1, 1, 0], spline([1, w, 1]))).lines;
    for (let k = 0; k < round.length; k += 3) assert.ok(Math.abs(Math.hypot(round[k], round[k + 1]) - 1) < 1e-5);
    const plain = sketchOf(curveOf('FNurbsCurve<Precision>', [0, 0, 0, 1, 1, 0], spline(null))).lines;
    near([...plain.slice(plain.length / 2, plain.length / 2 + 3)], [0.75, 0.75, 0]);
});

test("a curve that can't be right is left out, and what is after it isn't taken for it", () => {
    const wrong = curveOf('CircleArc<double>', [0, 0, 0, 1, 1, 0], [...u32(120), ...doubles(0, 1, 2, 1, 1, 0, 0, 0, 1, 0, Infinity, 3, 1, 0)]);
    assert.equal(sketchOf(wrong).lines, null);
    const endless = curveOf('FNurbsCurve<Precision>', [0, 0, 0, 1, 1, 0], [...u32(3, 0xffffffff), ...none(40)]);
    assert.equal(sketchOf(endless).lines, null);
    assert.equal(sketchOf(wrong, quarter).lineStarts.length, 1);
});

test('a linked design goes where the occurrence whose record names it is', async () => {
    const GUID = '12345678-1234-4234-8234-123456789012';
    const record = (id, name) => {
        const bytes = new Uint8Array(700);
        bytes.set([...u32(3), ...new TextEncoder().encode('123'), ...u32(id)]);
        bytes.set(wide(name), 460);
        return [...bytes];
    };
    const files = (scenery, segment) => zipOf({
        'x[Active]/OGS/DefaultScene/world': scenery, 'x[Active]/OGS/DefaultScene/stream_mesh_000': new Uint8Array(4), 'x[Active]/OGS/DefaultScene/Fusion_mesh_000': packed,
        ...(segment ? { 'x[Active]/Design1/BulkStream.dat': new Uint8Array(segment) } : {}),
        'RedirectionsStream.dat': new TextEncoder().encode(JSON.stringify({
            references: [{ type: 'XREF', relativePath: 'part.f3d', properties: [{ neutronRole: { value: GUID } }] }], designs: [{ targetFileName: 'part.f3d', 'file-version': 2 }],
        })),
    });
    // Only the second occurrence's record names the part.
    const root = files(design([...placed(21, 5), ...placed(22, 7)]), [...none(8), ...record(21, 'another'), ...record(22, GUID)]);
    const part = files(new Uint8Array([...body(), ...none(16)]));
    const assembly = await readDesign(root);
    const names = await placeReferences(assembly, root, listZip(zipOf({ 'part.f3d': part })), new Map([['part.f3d', 'Part']]));
    assert.deepEqual([...names], ['part.f3d']);
    const [link] = assembly.components.filter((component) => component.reference);
    assert.deepEqual([link.name, link.bodies[0].triangles[0]], ['Part v2', 7]);
    // One that links itself is put in once.
    const loop = await readDesign(root);
    await placeReferences(loop, root, listZip(zipOf({ 'part.f3d': root })), new Map());
    assert.equal(loop.links.length, 1);
});

test("a B-rep file that doesn't say which bodies are in it goes by its twin", () => {
    const [history, plain, other] = [{ name: 'a.smbh', bodies: [0] }, { name: 'a.smb', bodies: [218, 226] }, { name: 'b.smb', bodies: [300] }];
    const files = [{ shape: history }, { shape: other }];
    findBodies(files, [history, plain, other]);
    assert.deepEqual(files.map(({ shape }) => shape), [plain, other]);
    // With two it could be, neither is guessed at.
    const unsure = [{ shape: history }];
    findBodies(unsure, [history, plain, other]);
    assert.equal(unsure[0].shape, history);
});
