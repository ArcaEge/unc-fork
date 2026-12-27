// Joints, dragging and measuring.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMechanism } from '../src/assembly/mechanism.js';
import { createSolver } from '../src/assembly/solver.js';
import { readJoints } from '../src/formats/freecad/joints.js';
import { measure, ready } from '../src/index.js';

await ready();
const near = (a, b, within = 1e-6) => assert.ok(Math.abs(a - b) < within, `${a} should be ${b}`);
const block = (x) => ({ bodies: [{ triangles: Float32Array.of(x, 0, 0, x + 1, 0, 0, x, 1, 1) }], sketches: [] });
const still = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const joint = (type, a, b, origin = [0, 0, 0], z = [1, 0, 0]) => ({ type, a, b, origin, z, x: [0, 1, 0], name: `${type} 1` });

test('parts fastened together move as one, along their joint only', () => {
    // 1 is held still; 2 slides along x on it; 3 is fastened to 2.
    const mechanism = createMechanism({ components: [block(0), block(1), block(2), block(3)], grounded: [1], joints: [joint('slider', 1, 2), joint('fastened', 2, 3)] });
    const slider = mechanism.clusterOf(3);
    assert.deepEqual(slider.components, [2, 3]);
    assert.equal(mechanism.clusterOf(1).locked, true);
    assert.equal(mechanism.clusterOf(0), null);
    assert.deepEqual(mechanism.motion(slider).move, [0, 0, 1]);
    const poses = mechanism.drag(mechanism.clusters.map(still), slider.index, { local: [2, 0, 0], point: [4, 1, 0], turn: null });
    const [x, y, z] = poses[slider.index].slice(12, 15);
    near(x, 2, 1e-2);
    near(y, 0, 1e-2);
    near(z, 0, 1e-2);
});

test('a hinge stops at its limits, each its own way round', () => {
    // 2 turns about z on 1, from -45 to +90 degrees of where it was drawn.
    const hinge = { ...joint('revolute', 1, 2, [0, 0, 0], [0, 0, 1]), x: [1, 0, 0], limits: { turn: [-Math.PI / 4, Math.PI / 2] } };
    const design = { components: [block(0), block(10), block(2)], grounded: [1], joints: [hinge] };
    const angleTo = (degrees) => {
        const mechanism = createMechanism(design);
        const part = mechanism.clusterOf(2);
        const a = (degrees * Math.PI) / 180;
        const poses = mechanism.drag(mechanism.clusters.map(still), part.index, { local: [2.5, 0, 0], point: [2.5 * Math.cos(a), 2.5 * Math.sin(a), 0], turn: null });
        const m = poses[part.index];
        return (Math.atan2(m[1], m[0]) * 180) / Math.PI;
    };
    near(angleTo(30), 30, 0.5);
    near(angleTo(-30), -30, 0.5);
    near(angleTo(150), 90, 0.5);
    near(angleTo(-120), -45, 0.5);
});

test('a slider stops at its limits, and a limit on a turn it lacks does nothing', () => {
    const rail = { ...joint('slider', 1, 2), limits: { slide: [-1, 0.5], turn: [0, 0] } };
    const design = { components: [block(0), block(10), block(2)], grounded: [1], joints: [rail] };
    const slideTo = (x) => {
        const mechanism = createMechanism(design);
        const part = mechanism.clusterOf(2);
        return mechanism.drag(mechanism.clusters.map(still), part.index, { local: [2, 0, 0], point: [2 + x, 0, 0], turn: null })[part.index][12];
    };
    near(slideTo(0.3), 0.3, 1e-2);
    near(slideTo(3), 0.5, 1e-2);
    near(slideTo(-4), -1, 1e-2);
});

test('parts at a limit follow one that is dragged, and do not hold it back', () => {
    const solver = createSolver({
        parts: 3, size: 10, centres: [[0, 0, 0], [1, 0, 0], [2, 0, 0]],
        joints: [
            { a: null, b: 0, type: 'slider', frame: still() },
            // At the end of its range, and held there by the two after it.
            { a: 0, b: 1, type: 'slider', frame: still(), limits: { slide: [0, 1] } },
            { a: 1, b: 2, type: 'planar', frame: still() },
            { a: 0, b: 2, type: 'planar', frame: still() },
        ],
    });
    const poses = solver.drag([still(), still(), still()], 0, { local: [0, 0, 0], point: [0, 0, -4], turn: null });
    for (const pose of poses) assert.ok(Math.abs(pose[14] + 4) < 1e-6);
});

test('a part moved without the solver is brought back within its limits', () => {
    // A hinge on 1 at (5, 0, 0), about z: 2 may turn from 0 to 90 degrees.
    const hinge = { ...joint('revolute', 1, 2, [5, 0, 0], [0, 0, 1]), x: [1, 0, 0], limits: { turn: [0, Math.PI / 2] } };
    const mechanism = createMechanism({ components: [block(0), block(10), block(2)], grounded: [1], joints: [hinge] });
    const part = mechanism.clusterOf(2);
    const turnedBy = (degrees) => {
        const a = (degrees * Math.PI) / 180;
        const [c, s] = [Math.cos(a), Math.sin(a)];
        // About (5, 0, 0): p -> R (p - h) + h.
        return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 5 - 5 * c, -5 * s, 0, 1];
    };
    const poses = mechanism.clusters.map(still);
    poses[part.index] = turnedBy(45);
    assert.equal(mechanism.limit(poses, part.index), null);
    poses[part.index] = turnedBy(120);
    const back = mechanism.limit(poses, part.index);
    const product = Array.from({ length: 16 }, (_, k) => [0, 1, 2, 3].reduce((sum, i) => sum + back[i * 4 + (k % 4)] * poses[part.index][Math.floor(k / 4) * 4 + i], 0));
    turnedBy(90).forEach((v, k) => near(product[k], v, 1e-9));
    assert.deepEqual(mechanism.motion(part).limits, { turn: [0, Math.PI / 2], slide: null });
});

test('FreeCAD joint limits are counted from where the parts are drawn', () => {
    // A hinge drawn turned 30 degrees, limited by FreeCAD to -45..90 from
    // where its coordinate systems meet, may turn -75..60 from as drawn.
    const node = (name, attrs = {}, children = []) => ({ name, attrs, children });
    const prop = (tag, attrs, children = []) => node('Property', {}, [node(tag, attrs, children)]);
    const turned = (degrees) => prop('PropertyPlacement', { Px: 0, Py: 0, Pz: 0, Q0: 0, Q1: 0, Q2: Math.sin((degrees * Math.PI) / 360), Q3: Math.cos((degrees * Math.PI) / 360) });
    const properties = new Map([
        ['Proxy', prop('Python', { class: 'Joint' })],
        ['JointType', prop('Integer', { value: 0 }, [node('CustomEnumList', {}, [node('Enum', { value: 'Revolute' })])])],
        ['Reference1', prop('XLink', { name: 'A', sub: '' })],
        ['Reference2', prop('XLink', { name: 'B', sub: '' })],
        ['Placement1', turned(0)],
        ['Placement2', turned(30)],
        ['EnableAngleMin', prop('Bool', { value: 'true' })], ['AngleMin', prop('Float', { value: -45 })],
        ['EnableAngleMax', prop('Bool', { value: 'true' })], ['AngleMax', prop('Float', { value: 90 })],
    ]);
    const part = (label) => ({ type: 'Part::Feature', label, properties: new Map() });
    const objects = new Map([['A', part('A')], ['B', part('B')], ['J', { type: 'App::FeaturePython', label: 'J', properties }]]);
    const flat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    const { joints } = readJoints(objects, ['J'], { components: ['', 'A', 'B'], componentFor: (n) => n, partOf: (n) => n, partMatrix: () => flat, placementOf: () => flat, toCm: (m) => m });
    const [min, max] = joints[0].limits.turn.map((v) => (v * 180) / Math.PI);
    near(min, -75);
    near(max, 60);
});

test('a design with no joints has no mechanism', () => {
    assert.equal(createMechanism({ components: [block(0)], joints: [] }), null);
});

test('curves are recognised from their pieces', () => {
    const ring = Array.from({ length: 33 }, (_, k) => [3 * Math.cos((k / 32) * 2 * Math.PI), 3 * Math.sin((k / 32) * 2 * Math.PI), 0]);
    const pieces = (points) => points.slice(1).map((point, k) => [points[k], point]);
    const circle = measure.describeCurve(pieces(ring));
    assert.equal(circle.type, 'Circle');
    near(circle.radius, 3);
    const arc = measure.describeCurve(pieces(ring.slice(0, 9)));
    assert.equal(arc.type, 'Arc');
    near(arc.angle, Math.PI / 2);
    const line = measure.describeCurve(pieces([[0, 0, 0], [1, 0, 0], [5, 0, 0]]));
    assert.deepEqual([line.type, line.length], ['Line', 5]);
});

test('two flat faces give their distance and how far apart their planes are', () => {
    const face = (z, x = 0) => {
        const triangles = [[[x, 0, z], [x + 1, 0, z], [x + 1, 1, z]]];
        return { ...measure.describeFace(triangles), triangles, segments: triangles.flatMap(([a, b, c]) => [[a, b], [b, c], [c, a]]) };
    };
    const found = measure.between(face(0), face(2, 3));
    near(found.planeToPlane, 2);
    near(found.gap, Math.hypot(2, 2));
    near(found.angle, 0);
});
