// Fusion's joints, from segments made up here: each record is a tag, its id and
// what its class holds, and a directory beside them says which class is which.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMechanism } from '../src/assembly/mechanism.js';
import { readDirectory } from '../src/formats/fusion/directory.js';
import { joinComponents, readJoints } from '../src/formats/fusion/joints.js';

const CLASSES = {
    joint: '8DFDD543', asBuilt: 'AA8B3D40', linkStep: '29098FE8', object: '7F5A0426', motionLink: '3A218162',
    side: '2E3AC990', tracking: 'FF415D89', tracked: '96CBEA21', occurrence: 'CE2913AA', component: 'E03784ED', held: '904F885E',
    constraintStep: 'D0F69AAA', constraint: 'B28DF3D0', member: '239CEEDA', distance: '123F7725', angle: '5326F5F0', middle: '9DEB695F',
};
const names = Object.keys(CLASSES);

const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const f64 = (...v) => Buffer.concat(v.map((x) => { const b = Buffer.alloc(8); b.writeDoubleLE(x); return b; }));
const zeros = (n) => Buffer.alloc(n);
const byte = (...v) => Buffer.from(v);
const text = (s) => Buffer.concat([u32(s.length), Buffer.from(s, 'latin1')]);
const wide = (s) => Buffer.concat([u32(s.length), Buffer.from(s, 'utf16le')]);
const link = (id) => Buffer.concat([byte(1), u64(id), zeros(2)]);
const outside = (id) => Buffer.concat([byte(1), u64(id), byte(1), u64(9), byte(0), u32(36), Buffer.alloc(36, 'A'), byte(0)]);
const list = (ids, one = link) => Buffer.concat([u32(ids.length), ...ids.map((id) => one(id))]);
const numbered = (ids) => Buffer.concat([u32(ids.length), ...ids.flatMap((id) => [id < 0 ? outside(-id) : link(id), u32(3)])]);
const guid = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const START = Buffer.concat([u32(0), byte(1)]);

// A segment and its directory, from [class, id, what it holds] each.
function segmentOf(records, version = 6) {
    const parts = [];
    const starts = [];
    let at = 0;
    for (const [name, id, ...holds] of records) {
        const record = Buffer.concat([u32(3), Buffer.from(String(256 + names.indexOf(name))), u64(id), ...holds]);
        starts.push(Buffer.concat([u64(id), u64(at)]));
        parts.push(record);
        at += record.length;
    }
    const meta = Buffer.concat([
        text('FusionDesignSegmentType'), text(''), wide('00000000-0000-0000-0000-000000000000'), zeros(9), u32(names.length),
        ...names.flatMap((name) => [text(`${CLASSES[name]}-0000-0000-0000-000000000000`), text(''), u32(name === 'object' ? version : 1), text('Component'), u32(1), u64(1)]),
        u32(1), u64(1),
        u32(starts.length), ...starts, u32(0),
    ]);
    const segment = new Uint8Array(Buffer.concat(parts));
    return { segment, directory: readDirectory(new Uint8Array(meta), segment) };
}

const occurrence = (id, component, held) => ['occurrence', id, START, numbered([component]), byte(0), byte(held ? 1 : 0), wide(guid(999)), wide(guid(id))];
const at = (x, y, z) => Buffer.concat([byte(0), f64(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1)]);
const side = (frame, path, { links = null, from = 3 } = {}) => Buffer.concat([
    frame || byte(1), list(links || []), byte(links ? 2 : 3), u32(path.length), ...path.map(u32), link(12345), list([from]),
]);
// A joint's step and all that hangs off it, from id `own` on. `ways` has the
// limits of each way it can move: [max, min], null for none.
function joint(own, { step = 'joint', kind = 0, ways = {}, along, sides, picked }) {
    const tracks = picked.flatMap((outer, k) => [
        ['side', own + 10 + k * 3, zeros(5), link(own + 11 + k * 3)],
        ['tracking', own + 11 + k * 3, zeros(5), link(own + 12 + k * 3)],
        ['tracked', own + 12 + k * 3, zeros(5), wide(outer ? guid(outer) : '00000000-0000-0000-0000-000000000000')],
    ]);
    const way = (k) => (ways[k] ? Buffer.concat([
        list([own + 1]), byte(ways[k][0] === null ? 0 : 1, ways[k][1] === null ? 0 : 1, 0), zeros(9), f64(ways[k][0] ?? 0, ways[k][1] ?? 0, 0), u32(k < 3 ? k : k + 3),
    ]) : u32(0));
    return [
        [step, own, zeros(5), ...(step === 'asBuilt' ? [link(own + 10)] : []), ...picked.map((_, k) => link(own + 10 + k * 3)), link(own + 1), zeros(20)],
        ['object', own + 1, START, numbered(along), byte(0), ...[0, 1, 2, 3, 4, 5].map(way), u32(kind), byte(0), u32(own), byte(0), u32(sides.length), ...sides, zeros(5), link(12)],
        ...tracks,
    ];
}
const moved = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const body = { triangles: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0) };
const part = (matrix, parent = null) => ({ matrix, parent, bodies: [body], sketches: [] });
// The root component 3 holds occurrences 20 (of 4) and 21 (of 5), and 5 holds 22 (of 6).
const tree = (held = {}) => [
    ['component', 3], ['held', 7, zeros(5), list([20, 21])],
    ['component', 14], ['held', 15, zeros(5), list([])],
    ['component', 16], ['held', 17, zeros(5), list([22])],
    ['component', 18], ['held', 19, zeros(5), list([])],
    occurrence(20, 14, held[20]), occurrence(21, 16, held[21]), occurrence(22, 18, held[22]),
];
const chains = [[], [20], [21], [21, 22]];
const wayOf = (components, ids = [3, 14, 16, 18]) => (component) => ({ chain: chains[components.indexOf(component)], id: ids[components.indexOf(component)] });

test('a hinge holds the parts its paths lead to, within its limits', () => {
    const { segment, directory } = segmentOf([...tree({ 20: true, 22: true }), ...joint(100, {
        kind: 1, ways: { 2: [2, -1] }, along: [20, 21, 22], picked: [21, 20],
        sides: [side(at(1, 0, 0), [2, 3]), side(at(6, 0, 0), [1])],
    })]);
    const read = readJoints(segment, directory);
    assert.deepEqual(read.joints[0].sides.map((one) => one.occurrences), [[21, 22], [20]]);
    const components = [part(null), part(moved(0, 0, 0)), part(moved(5, 0, 0)), part(moved(5, 0, 0), 2)];
    const joined = joinComponents(components, [{ chain: [], read }], wayOf(components));
    assert.deepEqual(joined.grounded, [1]);
    assert.deepEqual(joined.carried, [[3, 2]]);
    const [hinge] = joined.joints;
    assert.equal(hinge.type, 'revolute');
    // The first side turns against the second.
    assert.deepEqual([hinge.a, hinge.b, hinge.origin, hinge.z], [1, 3, [6, 0, 0], [0, 0, 1]]);
    assert.deepEqual(hinge.limits, { turn: [-1, 2], slide: null });
    const mechanism = createMechanism({ components, ...joined });
    assert.equal(mechanism.clusterOf(1).locked, true);
    // What is held in a part moves with it.
    assert.equal(mechanism.clusterOf(3), mechanism.clusterOf(2));
    assert.equal(mechanism.motion(mechanism.clusterOf(2)).label, 'Revolute');
});

test('limits count from where a slider was drawn', () => {
    const { segment, directory } = segmentOf([...tree({ 20: true }), ...joint(100, {
        step: 'asBuilt', kind: 2, ways: { 5: [4, null] }, along: [20, 21], picked: [21, 20], sides: [side(null, [2]), side(null, [1])],
    })]);
    const components = [part(null), part(null), part(moved(0, 0, 1.5)), part(null, 2)];
    const { joints: [slider] } = joinComponents(components, [{ chain: [], read: readJoints(segment, directory) }], wayOf(components));
    assert.deepEqual([slider.type, slider.name, slider.limits], ['slider', 'As-Built Joint 100', { turn: null, slide: [null, 2.5] }]);
});

test('a motion link gears two joints, the other way round when it is reversed', () => {
    const gears = (reversed) => {
        const { segment, directory } = segmentOf([...tree(),
            ...joint(100, { ways: { 2: [null, null] }, along: [20], picked: [20, null], sides: [side(null, [1]), side(null, [])] }),
            ...joint(200, { ways: { 2: [null, null] }, along: [21], picked: [21, null], sides: [side(null, [2]), side(null, [])] }),
            ['linkStep', 300, zeros(5), link(301), zeros(8)],
            ['motionLink', 301, START, numbered([201, 101]), byte(0), u32(8), link(101), link(201), u32(2), u32(2), zeros(8), byte(reversed), zeros(5), f64(2, 1), zeros(8)],
        ]);
        const components = [part(null), part(null), part(null), part(null, 2)];
        return joinComponents(components, [{ chain: [], read: readJoints(segment, directory) }], wayOf(components));
    };
    assert.deepEqual(gears(1).relations, [{ kind: 'gear', first: 0, second: 1, ratio: -0.5 }]);
    assert.deepEqual(gears(0).relations, [{ kind: 'gear', first: 0, second: 1, ratio: 0.5 }]);
    // The root component is the ground.
    assert.equal(gears(0).joints[0].a, null);
    assert.deepEqual(gears(0).grounded, []);
});

test('a rigid group holds all its parts, and one in a linked design is found', () => {
    const { segment, directory } = segmentOf([...tree(), occurrence(23, 0), ...joint(100, {
        kind: 11, along: [20, 21, 23, -22], picked: [20, 21, 23], step: 'asBuilt',
        sides: [side(null, [8], { links: [20] }), side(null, [9], { links: [21] }), side(null, [4, 1])],
    })]);
    const read = readJoints(segment, directory);
    assert.deepEqual(read.joints[0].sides.map((one) => one.occurrences), [[20], [21], [23, 22]]);
    const components = [part(null), part(null), part(null), part(null, 2)];
    const { joints } = joinComponents(components, [{ chain: [], read }], wayOf(components));
    assert.deepEqual(joints.map(({ type, a, b }) => [type, a, b]), [['fastened', 1, 2]]);
});

// A constraint's step and all that hangs off it, from id `own` on. Each rule is
// [class, what it is, frames], the first half of them on the first side.
function constraint(own, { along, picked, paths, rules }) {
    const end = (path) => side(null, path);
    const bare = (path) => side(null, path).subarray(1);
    const head = { distance: 53, angle: 90, middle: 25 };
    return [
        ['constraintStep', own, zeros(5), ...picked.map((_, k) => link(own + 10 + k * 3)), link(own + 1), wide('GeometricRelationship'), u32(7), zeros(20)],
        ['constraint', own + 1, START, numbered(along), byte(1), u32(0), list(rules.map((_, k) => own + 30 + k * 2)), link(own),
            Buffer.alloc(4, 0xff), byte(0), u32(paths.length), ...paths.map(end), zeros(5), link(12)],
        ...picked.flatMap((outer, k) => [
            ['side', own + 10 + k * 3, zeros(5), link(own + 11 + k * 3)],
            ['tracking', own + 11 + k * 3, zeros(5), link(own + 12 + k * 3)],
            ['tracked', own + 12 + k * 3, zeros(5), wide(guid(outer))],
        ]),
        ...rules.flatMap(([name, what, frames], k) => [
            ['member', own + 30 + k * 2, zeros(6), link(own + 31 + k * 2), link(own + 1)],
            [name, own + 31 + k * 2, zeros(6), u32(what), zeros(head[name] - 25), u32(frames.length), zeros(24 * frames.length), u32(1),
                list(frames, () => u32(2)), u32(frames.length), ...frames, u32(0), u32(2), ...paths.map(bare), link(own + 30 + k * 2)],
        ]),
    ];
}
// A frame at a point whose z is one of the axes.
const facing = (axis, x, y, z) => Buffer.concat([byte(0), f64(...{ x: [0, 0, 1, x, 1, 0, 0, y, 0, 1, 0, z], y: [0, 1, 0, x, 0, 0, 1, y, 1, 0, 0, z], z: [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z] }[axis], 0, 0, 0, 1)]);
const constrained = (rules, more = {}) => {
    const { segment, directory } = segmentOf([...tree({ 20: true, 22: true }), ...constraint(100, { along: [20, 21], picked: [21, 20], paths: [[2], [1]], rules, ...more })]);
    const components = [part(null), part(null), part(moved(0, 0, 5)), part(moved(0, 0, 5), 2)];
    return joinComponents(components, [{ chain: [], read: readJoints(segment, directory) }], wayOf(components));
};

test('constraints hold parts as the joint that lets the same happen', () => {
    // The second part is 5 up. A pin on x 3, y 2, and faces 1 apart.
    const pin = ['distance', 3, [facing('z', 3, 2, 0), facing('z', 3, 2, 40)]];
    const top = ['distance', 5, [facing('z', 0, 0, 0), facing('z', 9, 9, 4)]];
    const [hinge] = constrained([pin, top]).joints;
    assert.deepEqual([hinge.type, hinge.name, hinge.a, hinge.b], ['revolute', 'Constraint 7', 1, 2]);
    assert.ok(Math.hypot(hinge.origin[0] - 3, hinge.origin[1] - 2) < 1e-9);
    assert.equal(constrained([pin]).joints[0].type, 'cylindrical');
    assert.equal(constrained([top]).joints[0].type, 'planar');
    // In the middle between two faces, which are 2 and 6 along y on both.
    const middle = ['middle', 3, [facing('y', 0, 2, 0), facing('y', 0, 6, 0), facing('y', 0, 3, 0), facing('y', 0, 5, 0)]];
    assert.equal(constrained([top, middle]).joints[0].type, 'slider');
    const angle = ['angle', 1, [facing('x', 0, 0, 0), facing('x', 0, 0, 0)]];
    assert.equal(constrained([pin, top, angle]).joints[0].type, 'fastened');
    // A line along a plane is a pin in a slot, once the parts lie flat.
    const slot = constrained([top, ['distance', 4, [facing('z', 1, 7, 0), facing('y', 0, 7, 0)]]]).joints[0];
    assert.deepEqual([slot.type, slot.b, slot.origin.slice(0, 2)], ['pinSlot', 2, [1, 7]]);
});

test('a constraint that the parts are not where it says is left out', () => {
    assert.deepEqual(constrained([['distance', 3, [facing('z', 3, 2, 0), facing('z', 4, 2, 0)]]]).joints, []);
});

test('a part that a constraint would let slip out goes with what it is in', () => {
    const { segment, directory } = segmentOf([...tree({ 20: true }), ...constraint(100, {
        along: [21, 22], picked: [21, 21], paths: [[2, 3], [2]], rules: [['distance', 5, [facing('z', 0, 0, 0), facing('z', 0, 0, 0)]]],
    })]);
    const components = [part(null), part(null), part(null), part(null, 2)];
    assert.deepEqual(joinComponents(components, [{ chain: [], read: readJoints(segment, directory) }], wayOf(components)).carried, [[3, 2]]);
});

test('joints laid out some other way are left alone', () => {
    const records = [...tree(), ...joint(100, { along: [20, 21], picked: [20, 21], sides: [side(null, [1]), side(null, [2])] }),
        ...constraint(200, { along: [20, 21], picked: [21, 20], paths: [[2], [1]], rules: [['distance', 5, [facing('z', 0, 0, 0), facing('z', 0, 0, 0)]]] })];
    const older = segmentOf(records, 5);
    assert.equal(readJoints(older.segment, older.directory), null);
    const { segment, directory } = segmentOf(records);
    assert.equal(readJoints(segment, directory).joints.length, 1);
    // Damaged anywhere, it gives what it can or nothing, and never throws.
    for (let k = 0; k < segment.length; k += 7) {
        const damaged = segment.slice();
        damaged[k] ^= 0xff;
        readJoints(damaged, directory);
    }
    assert.equal(readDirectory(new Uint8Array(200), segment), null);
    assert.equal(readJoints(segment, null), null);
});
