// Writing bodies to STEP, 3MF and STL, and opening them again.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnc } from '../src/index.js';
import { giveExact } from '../src/core/exact.js';
import { mended } from '../src/export/facets.js';
import { joinShapes } from '../src/export/kernel-shape.js';
import { measureOf, moveBetween } from '../src/export/same.js';
import { closes, helixCurve, helixPoint, offsetSurface, pinchedSurface, splinePoint, sweptSurface } from '../src/export/splines.js';
import { readBrepShape } from '../src/formats/freecad/brep-shape.js';
import { massOf, sameMass } from '../src/core/mass.js';
import { stlBox, threemfBox } from './files.js';
import { mesher } from './occt.js';

const unc = createUnc({ mesher });
const near = (a, b, within) => assert.ok(Math.abs(a - b) <= within, `${a} is not ${b}`);
const again = async ({ blob, extension }) => unc.open(blob, { name: `again.${extension}` });
const all = (design) => design.components.flatMap(({ bodies }) => bodies);
const partsOf = (design) => design.components.filter(({ bodies }) => bodies.length).map(({ name, bodies }) => ({ name, bodies }));

// A cylinder of radius 1 and height 2 cm, as kernel-shape.js would give it.
const circle = (z) => ({ kind: 'ellipse', centre: [0, 0, z], major: [1, 0, 0], minor: [0, 1, 0] });
const cylinder = () => ({
    vertices: [[1, 0, 0], [1, 0, 2]],
    edges: [{ a: 0, b: 0, from: 0, to: 2 * Math.PI, curve: circle(0) }, { a: 1, b: 1, from: 0, to: 2 * Math.PI, curve: circle(2) }],
    shells: [{ lump: 0, faces: [
        { reversed: false, surface: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, -1] }, loops: [[{ edge: 0, backwards: true }]] },
        { reversed: false, surface: { kind: 'plane', point: [0, 0, 2], normal: [0, 0, 1] }, loops: [[{ edge: 1, backwards: false }]] },
        { reversed: false, surface: { kind: 'cone', centre: [0, 0, 0], axis: [0, 0, 1], major: [1, 0, 0], sine: 0, cosine: 1, ratio: 1 },
            loops: [[{ edge: 0, backwards: false }], [{ edge: 1, backwards: true }]] },
    ] }],
});
// Its triangles, coarse: eight sides.
function drum() {
    const out = [];
    const at = (k, z) => [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4), z];
    for (let k = 0; k < 8; k++) {
        out.push([0, 0, 0], at(k + 1, 0), at(k, 0), [0, 0, 2], at(k, 2), at(k + 1, 2));
        out.push(at(k, 0), at(k + 1, 0), at(k + 1, 2), at(k, 0), at(k + 1, 2), at(k, 2));
    }
    return Float32Array.from(out.flat());
}

test('writes a mesh as a solid of flat faces', async () => {
    const design = await unc.open(new Blob([stlBox([10, 20, 30])]), { name: 'box.stl' });
    const made = await design.export(partsOf(design), 'step');
    assert.deepEqual(made.flat, all(design));
    const text = await made.blob.text();
    assert.equal(text.match(/ADVANCED_FACE\(/g).length, 6);
    assert.equal(text.match(/MANIFOLD_SOLID_BREP\(/g).length, 1);
    const back = await again(made);
    const { volume, closed } = back.properties(all(back));
    assert.ok(closed);
    near(volume, 6, 1e-6);
});

test('writes a known shape with its true surfaces', async () => {
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    const body = giveExact({ name: "Dowel 'ø'", color: [1, 0, 0], triangles: drum() }, async () => cylinder());
    const made = await design.export([{ name: 'Pins', bodies: [body] }, { name: 'Box', bodies: all(design) }], 'step', { name: 'Two parts' });
    assert.deepEqual(made.flat, all(design));
    const text = await made.blob.text();
    assert.equal(text.match(/CYLINDRICAL_SURFACE\(/g).length, 1);
    assert.equal(text.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/g).length, 2);
    const back = await again(made);
    const pin = all(back).find(({ color }) => color?.[0] > 0.9 && color[1] < 0.1);
    // Closer to a cylinder than the eight sides it was drawn with (5.66).
    near(back.properties([pin]).volume, 2 * Math.PI, 0.12);
});

test('writes a rod swept, spun and offset as the solid it is', async () => {
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    const line = { kind: 'line', point: [1, 0, 0], direction: [0, 0, 1] };
    const slim = { kind: 'cone', centre: [0, 0, 0], axis: [0, 0, 1], major: [0.75, 0, 0], sine: 0, cosine: 1, ratio: 1 };
    for (const [surface, entity] of [
        [{ kind: 'swept', curve: circle(0), along: [0, 0, 1] }, 'SURFACE_OF_LINEAR_EXTRUSION'],
        [{ kind: 'spun', curve: line, point: [0, 0, 0], axis: [0, 0, 1] }, 'CYLINDRICAL_SURFACE'],
        [{ kind: 'offset', under: slim, distance: 0.25 }, 'OFFSET_SURFACE'],
    ]) {
        const shape = cylinder();
        shape.shells[0].faces[2].surface = surface;
        const body = giveExact({ name: 'Rod', triangles: drum() }, async () => shape);
        const made = await design.export([{ name: 'Rod', bodies: [body] }], 'step');
        assert.deepEqual(made.flat, [], entity);
        assert.equal((await made.blob.text()).match(new RegExp(`${entity}\\(`, 'g')).length, 1);
        const back = await again(made);
        near(back.properties(all(back)).volume, 2 * Math.PI, 0.12);
    }
});

// A tube of radius 1 round z, from below 0 to above 2, as a spline that starts and
// ends at x.
const half = Math.SQRT1_2;
const tube = {
    kind: 'spline', degrees: [2, 1], turned: false,
    knots: [[0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4], [0, 0, 1, 1]],
    points: [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]].map(([x, y], k) => [-0.5, 2.5].map((z) => [x, y, z, k % 2 ? half : 1])),
};

test('writes an offset of a surface that closes as what it comes to', async () => {
    assert.ok(closes(tube));
    assert.ok(!closes({ ...tube, knots: [[0, 0, 0, 1, 1, 1], tube.knots[1]], points: tube.points.slice(0, 3) }));
    const wider = offsetSurface(tube, 0.25, 1e-5);
    for (let t = 0; t <= 4; t += 0.05) near(Math.hypot(...splinePoint({ degree: 3, knots: wider.knots[0], points: wider.points.map((column) => column[0]) }, t).slice(0, 2)), 1.25, 1e-5);

    // A rod whose two round edges start away from where the tube does.
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    const shape = cylinder();
    const ring = (z) => ({ kind: 'ellipse', centre: [0, 0, z], major: [0, 1.25, 0], minor: [-1.25, 0, 0] });
    shape.vertices = [[0, 1.25, 0], [0, 1.25, 2]];
    shape.edges.forEach((edge, k) => { edge.curve = ring(k * 2); });
    shape.shells[0].faces[2].surface = { kind: 'offset', under: tube, distance: 0.25 };
    const made = await design.export([{ name: 'Rod', bodies: [giveExact({ name: 'Rod', triangles: drum() }, async () => shape)] }], 'step');
    assert.deepEqual(made.flat, []);
    assert.doesNotMatch(await made.blob.text(), /OFFSET_SURFACE/);
    const back = await again(made);
    near(back.properties(all(back)).volume, 2 * Math.PI * 1.25 ** 2, 0.15);
});

test('writes a ball with a hole in its side as more than the hole', async () => {
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    // Cut flat at 0.6 along x, where it is 0.8 across.
    const cut = { kind: 'ellipse', centre: [0.6, 0, 0], major: [0, 0.8, 0], minor: [0, 0, 0.8] };
    const shape = {
        vertices: [[0.6, 0.8, 0]],
        edges: [{ a: 0, b: 0, from: 0, to: 2 * Math.PI, curve: cut }],
        shells: [{ lump: 0, faces: [
            { reversed: false, surface: { kind: 'plane', point: [0.6, 0, 0], normal: [1, 0, 0] }, loops: [[{ edge: 0, backwards: false }]] },
            { reversed: false, surface: { kind: 'sphere', centre: [0, 0, 0], radius: 1 }, loops: [[{ edge: 0, backwards: true }]] },
        ] }],
    };
    const made = await design.export([{ name: 'Ball', bodies: [giveExact({ name: 'Ball', triangles: drum() }, async () => shape)] }], 'step');
    assert.deepEqual(made.flat, []);
    const back = await again(made);
    near(back.properties(all(back)).volume, (4 * Math.PI) / 3 - (Math.PI * 0.4 ** 2 * 2.6) / 3, 0.1);
});

test('says how closely a design fits, where its file does', async () => {
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    const rod = (name, loose) => ({ name, bodies: [giveExact({ name, triangles: drum() }, async () => ({ ...cylinder(), ...(loose ? { loose } : {}) }))] });
    const stated = async (parts) => [...(await (await design.export(parts, 'step')).blob.text()).matchAll(/LENGTH_MEASURE\(([^)]*)\)/g)].map((found) => Number(found[1]));
    assert.deepEqual(await stated([rod('Rod')]), [0.001]);
    // A little over what the file says, in millimetres.
    const loose = await stated([rod('Rod', 0.01), rod('Exact')]);
    assert.equal(loose.length, 1);
    near(loose[0], 0.105, 0.006);
});

// Where a spline surface of weighted points is at the start of both ways round.
const corner = ({ points }) => points[0][0].slice(0, 3);

test('keeps to the part of a crossed torus that is meant', () => {
    // A tube of radius 5 turned 3 from its axis reaches 8 out; its inside, 2.
    for (const [major, reach] of [[3, 8], [-3, 2]]) {
        const { points } = pinchedSurface({ centre: [0, 0, 0], axis: [0, 0, 1], major, minor: 5 });
        const out = points[0].map(([x, y]) => Math.hypot(x, y));
        // Every other one is on the tube itself.
        points[0].forEach(([, , z], k) => {
            if (k % 2) return;
            near(Math.hypot(out[k] - major, z), 5, 1e-9);
            assert.ok(out[k] <= reach + 1e-9);
        });
        // It meets the axis at 4 up and 4 down.
        near(out[0], 0, 1e-9);
        near(points[0][0][2], -4, 1e-9);
        near(points[0].at(-1)[2], 4, 1e-9);
    }
});

test('writes a mesh that has a triangle with no width', async () => {
    const design = await unc.open(new Blob([stlBox([10, 10, 10])]), { name: 'box.stl' });
    const list = [...all(design)[0].triangles];
    // One triangle's first side is cut in two, and the sliver between that and
    // the whole side beside it is a triangle too.
    const [a, b, c] = [0, 3, 6].map((k) => list.slice(k, k + 3));
    const middle = a.map((v, k) => (v + b[k]) / 2);
    const triangles = Float32Array.from([...a, ...middle, ...c, ...middle, ...b, ...c, ...a, ...b, ...middle, ...list.slice(9)]);
    for (const format of ['step', 'x_b']) {
        const back = await again(await design.export([{ name: 'Box', bodies: [{ name: 'Body', triangles }] }], format));
        const { volume, closed } = back.properties(all(back));
        assert.ok(closed);
        near(volume, 1, 1e-6);
        assert.equal(all(back)[0].faceStarts.length, 6);
    }
});

test('sweeps a spline as far as its face goes', () => {
    const curve = { kind: 'spline', degree: 1, knots: [0, 0, 1, 1], points: [[0, 0, 0, 1], [1, 0, 0.5, 1]] };
    const swept = sweptSurface({ curve, along: [0, 0, -2] }, [[0, 0, 3], [1, 0, -1]]);
    const heights = swept.points.flat().map((p) => p[2]);
    assert.ok(Math.min(...heights) < -1 && Math.max(...heights) > 3);
    assert.equal(corner(swept)[0], 0);
});

test('joins bodies drawn as one, and tells whether they are what is drawn', () => {
    const two = joinShapes([cylinder(), cylinder()]);
    assert.deepEqual([two.vertices.length, two.edges.length], [4, 4]);
    assert.deepEqual(two.shells.map(({ lump }) => lump), [0, 1]);
    assert.deepEqual(two.shells[1].faces[2].loops, [[{ edge: 2, backwards: false }], [{ edge: 3, backwards: true }]]);
    assert.equal(two.edges[3].a, 3);
    const moved = drum().map((v, k) => (k % 3 === 0 ? v + 50 : v));
    const [here, there] = [massOf([drum()]), massOf([moved])];
    near(here.volume, 5.657, 0.001);
    near(here.centre[2], 1, 1e-6);
    assert.ok(!sameMass(here, there));
    assert.ok(sameMass(here, there, ([x, y, z]) => [x + 50, y, z]));
    assert.ok(!sameMass(here, massOf([drum(), moved])));
});

// A cylinder of radius 5 and height 10 mm as OpenCascade writes one, laid
// along x and then moved 100 mm that way.
const LAID = `DBRep_DrawableShape

CASCADE Topology V3, (c) Open Cascade
Locations 3
1
1.11022302462516e-16               0               1               0 
              0               1               0               0 
             -1               0 1.11022302462516e-16               0 
1
              1               0               0             100 
              0               1               0               0 
              0               0               1               0 
2  1 1 2 1 0
Curve2ds 6
1 0 10 1 0 
2 0 0 1 0 -0 1 5
1 6.2831853071795862 -0 0 1 
1 0 -0 0 1 
1 0 0 1 0 
2 0 0 1 0 -0 1 5
Curves 3
2 0 0 10 0 0 1 1 0 -0 -0 1 0 5
1 5 -1.2246467991473533e-15 0 0 0 1 
2 0 0 0 0 0 1 1 0 -0 -0 1 0 5
Polygon3D 0
PolygonOnTriangulations 0
Surfaces 3
2 0 0 0 0 0 1 1 0 -0 -0 1 0 5
1 0 0 10 0 0 1 1 0 -0 -0 1 0 
1 0 0 0 0 0 1 1 0 -0 -0 1 0 
Triangulations 0

TShapes 13
Ve
1e-07
5 -1.22464679914735e-15 10
0 0

0101101
*
Ed
 1e-07 1 1 0
1  1 0 0 6.28318530717959
2  1 1 0 0 6.28318530717959
2  2 2 0 0 6.28318530717959
0

0101000
+13 0 -13 0 *
Ve
1e-07
5 -1.22464679914735e-15 0
0 0

0101101
*
Ed
 1e-07 1 1 0
1  2 0 0 10
3  3 4CN 1 0 0 10
0

0101000
-13 0 +11 0 *
Ed
 1e-07 1 1 0
1  3 0 0 6.28318530717959
2  5 1 0 0 6.28318530717959
2  6 3 0 0 6.28318530717959
0

0101000
+11 0 -11 0 *
Wi

0101100
-12 0 +10 0 +9 0 -10 0 *
Fa
0  1e-07 1 0

0111000
+8 0 *
Wi

0101100
+12 0 *
Fa
0  1e-07 2 0

0111000
+6 0 *
Wi

0101100
-9 0 *
Fa
0  1e-07 3 0

0111000
-4 0 *
Sh

0101100
+7 0 +5 0 -3 0 *
So

1100000
+2 0 *

+1 3 `;

test('reads a FreeCAD shape as its own surfaces, where its places put it', async () => {
    const shape = readBrepShape(LAID, [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.1, 0]);
    const [{ faces }] = shape.shells;
    assert.deepEqual(faces.map(({ surface }) => surface.kind).sort(), ['cone', 'plane', 'plane']);
    for (const [x] of shape.vertices) assert.ok(Math.abs(x - 10) < 1e-9 || Math.abs(x - 11) < 1e-9, `${x}`);
    // Each edge is gone along once each way.
    const uses = new Map();
    for (const { edge, backwards } of faces.flatMap(({ loops }) => loops.flat())) uses.set(edge, (uses.get(edge) || 0) + (backwards ? -1 : 1));
    assert.deepEqual([...uses.values()], [0, 0, 0]);
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    const made = await design.export([{ name: 'Rod', bodies: [giveExact({ name: 'Rod', triangles: drum() }, async () => shape)] }], 'step');
    assert.deepEqual(made.flat, []);
    const back = await again(made);
    near(back.properties(all(back)).volume, Math.PI * 0.25, 0.02);
});

test('makes one that can\'t be written as it is of flat faces', async () => {
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    const broken = cylinder();
    broken.edges[0].curve = null;
    for (const read of [async () => broken, async () => null, async () => { throw new Error('no'); }]) {
        const body = giveExact({ name: 'Dowel', triangles: drum() }, read);
        const made = await design.export([{ name: 'Pins', bodies: [body] }], 'step');
        assert.deepEqual(made.flat, [body]);
        assert.equal((await made.blob.text()).match(/ADVANCED_FACE\(/g).length, 10);
    }
});

// A shape or some triangles, turned by `angle` round z and then moved.
const spun = (angle, [x, y, z]) => (p) => [p[0] * Math.cos(angle) - p[1] * Math.sin(angle) + x, p[0] * Math.sin(angle) + p[1] * Math.cos(angle) + y, p[2] + z];
function movedShape(shape, move) {
    const none = move([0, 0, 0]);
    const turn = (v) => move(v).map((c, k) => c - none[k]);
    const curve = ({ centre, major, minor, ...rest }) => ({ ...rest, centre: move(centre), major: turn(major), minor: turn(minor) });
    const surface = (one) => Object.fromEntries(Object.entries(one).map(([key, value]) => [key, !Array.isArray(value) ? value : key === 'centre' || key === 'point' ? move(value) : turn(value)]));
    return {
        vertices: shape.vertices.map(move),
        edges: shape.edges.map((edge) => ({ ...edge, curve: curve(edge.curve) })),
        shells: shape.shells.map((shell) => ({ ...shell, faces: shell.faces.map((face) => ({ ...face, surface: surface(face.surface) })) })),
    };
}
const movedMesh = (triangles, move) => Float32Array.from(Array.from({ length: triangles.length / 3 }, (_, k) => move([...triangles.subarray(k * 3, k * 3 + 3)])).flat());

test('writes a part that is there several times once, and places it', async () => {
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    const [box] = all(design);
    const pin = (name, color, move) => ({ name, bodies: [
        giveExact({ name: 'Rod', color, triangles: movedMesh(drum(), move) }, async () => movedShape(cylinder(), move)),
        { ...box, name: 'Head', color: [0, 0, 1], triangles: movedMesh(box.triangles, (p) => move([p[0] + 3, p[1], p[2]])) },
    ] });
    const places = [[0, [0, 0, 0]], [1, [20, 0, 0]], [2, [0, 20, 5]], [3, [0, 40, 0]]].map((one) => spun(...one));
    const parts = [pin('Pin', [1, 0, 0], places[0]), pin('Pin', [1, 0, 0], places[1]), pin('Pin (1)', [1, 0, 0], places[2]), pin('Pin', [0, 1, 0], places[3])];
    const made = await design.export(parts, 'step');
    const text = await made.blob.text();
    const count = (entity) => text.match(new RegExp(`[= ]${entity}\\(`, 'g'))?.length || 0;
    // One for each name and colour, with a shape of its own, and one for the
    // whole.
    assert.equal(count('CYLINDRICAL_SURFACE'), 3);
    assert.equal(count('CLOSED_SHELL'), 6);
    assert.equal(count('PRODUCT'), 4);
    assert.equal(count('NEXT_ASSEMBLY_USAGE_OCCURRENCE'), 4);
    assert.deepEqual([count('STYLED_ITEM'), count('COLOUR_RGB')], [6, 3]);
    // Each copy's flat body is told of.
    assert.deepEqual(made.flat, parts.map(({ bodies }) => bodies[1]));
    const back = await again(made);
    const holding = back.components.filter(({ bodies }) => bodies.length);
    assert.deepEqual(holding.map(({ name }) => name), ['Pin', 'Pin', 'Pin (1)', 'Pin']);
    holding.forEach(({ bodies }, k) => {
        const { volume, centre } = massOf([bodies[0].triangles]);
        near(volume, 2 * Math.PI, 0.12);
        places[k]([0, 0, 1]).forEach((v, a) => near(centre[a], v, 0.001));
        massOf([bodies[1].triangles]).centre.forEach((v, a) => near(v, massOf([parts[k].bodies[1].triangles]).centre[a], 0.001));
    });
});

test('tells a part from its mirror image, and from one a little longer', () => {
    // Four corners that no turn puts on their mirror image.
    const corners = [[0, 0, 0], [3, 0, 0], [0, 2, 0], [0, 0, 1]];
    const mesh = (move) => [measureOf({ shape: null, triangles: Float32Array.from([[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]].flat().flatMap((k) => move(corners[k]))) })];
    const still = mesh((p) => p);
    const move = spun(0.7, [5, -3, 2]);
    const { turn, shift } = moveBetween(still, mesh(move));
    [0, 1, 2].forEach((a) => { near(shift[a], [5, -3, 2][a], 1e-5); near(turn[0][a], [Math.cos(0.7), Math.sin(0.7), 0][a], 1e-5); });
    assert.equal(moveBetween(still, mesh(([x, y, z]) => [-x, y, z])), null);
    assert.equal(moveBetween(still, mesh(([x, y, z]) => [x * 1.001, y, z])), null);
    // Shapes too: a rod, and a wider one with its ends in the same places.
    const rod = [measureOf({ shape: cylinder() })];
    const other = cylinder();
    other.shells[0].faces[2].surface.major = [1.001, 0, 0];
    assert.ok(moveBetween(rod, [measureOf({ shape: movedShape(cylinder(), move) })]));
    assert.equal(moveBetween(rod, [measureOf({ shape: other })]), null);
});

test('keeps a thread within a few millionths of its radius', () => {
    for (const taper of [0, 0.05, -0.2]) {
        const helix = { centre: [1, 2, 3], major: [2, 0, 0], minor: [0, 2, 0], pitch: [0, 0, 0.4], axis: [0, 0, 1], taper };
        const spline = helixCurve(helix, -1, 12);
        for (let t = -1; t <= 12; t += 0.01) {
            const [p, q] = [splinePoint(spline, t), helixPoint(helix, t)];
            assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 4e-6 * 2);
        }
    }
});

test('leaves nothing behind of a shape that turns out to be wrong', async () => {
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    const broken = cylinder();
    // An edge whose curve is somewhere else, met after others were written.
    broken.edges[1].curve = { kind: 'spline', degree: 1, knots: [0, 0, 7, 7], points: [[9, 9, 9, 1], [9, 9, 8, 1]] };
    const made = await design.export([{ name: 'Pins', bodies: [giveExact({ name: 'Dowel', triangles: drum() }, async () => broken)] }], 'step');
    assert.equal(made.flat.length, 1);
    const text = await made.blob.text();
    assert.ok(!/CIRCLE\(/.test(text));
    const ids = [...text.matchAll(/^#(\d+)=/gm)].map(([, id]) => Number(id));
    assert.deepEqual(ids, ids.map((_, k) => k + 1));
});

test('writes 3MF with names and colours, and STL', async () => {
    const design = await unc.open(new Blob([threemfBox([10, 20, 30])]), { name: 'box.3mf' });
    const [box] = all(design);
    const colors = new Float32Array(box.triangles.length).map((_, k) => (k < 9 ? [0, 0, 1][k % 3] : [0, 1, 0][k % 3]));
    const parts = [{ name: 'Lid & <co>', bodies: [{ ...box, name: 'A "lid"', color: [0, 1, 0], colors }, { ...box, name: 'Pin', color: [1, 0, 0] }] }];
    const three = await again(await design.export(parts, '3mf'));
    assert.deepEqual(all(three).map(({ name }) => name), ['A "lid"', 'Pin']);
    assert.ok(all(three)[0].colors);
    assert.deepEqual(Array.from(all(three)[1].color).map((v) => v.toFixed(2)), ['1.00', '0.00', '0.00']);
    near(three.properties([all(three)[1]]).volume, 6, 1e-4);
    const stl = await design.export(parts, 'stl');
    assert.equal(stl.blob.size, 84 + 24 * 50);
    near((await again(stl)).properties(all(await again(stl))).volume, 12, 1e-3);
});

test('closes hair gaps between faces, and leaves real openings', () => {
    // How many sides have no side the other way.
    const open = (triangles) => {
        const { points, corners } = mended(triangles);
        const sides = new Map();
        for (let k = 0; k < corners.length; k++) {
            const [a, b] = [corners[k], corners[k % 3 === 2 ? k - 2 : k + 1]];
            const [key, way] = a < b ? [a * points.length + b, 1] : [b * points.length + a, -1];
            sides.set(key, (sides.get(key) || 0) + way);
        }
        return [...sides.values()].reduce((sum, n) => sum + Math.abs(n), 0);
    };
    const whole = drum();
    assert.equal(open(whole), 0);
    // One side of the wall cut in two, its middle a hair off the straight.
    const at = whole.length - 18;
    const [a, b, c, d] = [whole.slice(at, at + 3), whole.slice(at + 3, at + 6), whole.slice(at + 6, at + 9), whole.slice(at + 15, at + 18)];
    const middle = [(a[0] + b[0]) / 2 + 0.002, (a[1] + b[1]) / 2, 0];
    assert.equal(open(Float32Array.from([...whole.slice(0, at), ...a, ...middle, ...d, ...middle, ...b, ...c, ...middle, ...c, ...d])), 0);
    // Without its last triangle, three are.
    assert.equal(open(whole.slice(0, -9)), 3);
});

test('stops when it is called off, and says when there is nothing', async () => {
    const design = await unc.open(new Blob([stlBox([1, 1, 1])]), { name: 'box.stl' });
    await assert.rejects(design.export(partsOf(design), 'step', { signal: AbortSignal.abort() }), { name: 'AbortError' });
    await assert.rejects(design.export([], 'stl'), /nothing to write/);
    const heard = [];
    await design.export(partsOf(design), 'stl', { onProgress: (event) => heard.push(event) });
    assert.deepEqual(heard, [{ done: 0, total: 1 }]);
});
