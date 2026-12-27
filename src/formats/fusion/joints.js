// A Fusion assembly's joints, from the design segment: the two parts each one
// holds, its frame, how they can move and how far (docs/formats/fusion-joints.md).

import { freedomOf } from '../../assembly/freedom.js';
import { undo } from '../../core/copies.js';
import { multiply } from '../../core/matrices.js';
import { add, cross, dot, length, scale, sub, unit } from '../../core/vectors.js';
import { findUtf16, utf16 } from './bytes.js';

// Classes, by the first digits of their GUIDs.
const JOINT_STEPS = ['8DFDD543', 'AA8B3D40'];
const AS_BUILT = 'AA8B3D40';
const LINK_STEP = '29098FE8';
const JOINT = '7F5A0426';
const MOTION_LINK = '3A218162';
const SIDE = '2E3AC990';
const TRACKING = 'FF415D89';
const TRACKED = '96CBEA21';
const OCCURRENCE = 'CE2913AA';
const COMPONENT = 'E03784ED';
const HELD = '904F885E';
const CONSTRAINT_STEP = 'D0F69AAA';
const CONSTRAINT = 'B28DF3D0';
const MEMBER = '239CEEDA';
// The kinds of rule a constraint is made of: something in line with, or at a
// distance from, something else; at an angle to it; or in the middle of it.
const DISTANCE = '123F7725';
const ANGLE = '5326F5F0';
const MIDDLE = '9DEB695F';
// How far into a rule's record the count of what it ties is.
const TIED = new Map([[DISTANCE, 53], [ANGLE, 90], [MIDDLE, 25]]);
// What a distance is between.
const AXES = 3;
const AXIS_AND_PLANE = 4;
const PLANES = 5;

// The one layout of a joint's record that is known.
const JOINT_VERSION = 6;
const RIGID_GROUP = 11;
const MOST = 5000;
const STILL = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// What a joint is called by the ways it can move: turns about x, y and z, then
// slides along them.
const KINDS = new Map([
    ['', 'fastened'], ['2', 'revolute'], ['5', 'slider'], ['2,5', 'cylindrical'],
    ['2,3', 'pinSlot'], ['2,3,4', 'planar'], ['0,1,2', 'ball'],
]);

// Reads a record's parts in order. What runs past its end throws.
function reader(segment, from, end) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    let at = from;
    const take = (length) => {
        if (at + length > end) throw new Error('past the end of a record');
        at += length;
        return at - length;
    };
    const byte = () => segment[take(1)];
    const word = () => view.getUint32(take(4), true);
    const number = () => view.getFloat64(take(8), true);
    const count = () => {
        const many = word();
        if (many > MOST) throw new Error('too many');
        return many;
    };
    // The id a link gives, or null for a link to nothing. One into another
    // design is longer, and its id is given as a negative number here, since the
    // other design's ids are its own.
    const link = () => {
        if (!byte()) return null;
        const start = take(10);
        const id = view.getUint32(start, true) + view.getUint32(start + 4, true) * 2 ** 32;
        if (!segment[start + 8]) return id;
        take(49);
        return -id;
    };
    const text = (width) => {
        const length = count() * width;
        return take(length);
    };
    return {
        skip: take, byte, word, number, link,
        links: () => Array.from({ length: count() }, link),
        numbered: () => Array.from({ length: count() }, () => { const id = link(); word(); return id; }),
        words: () => Array.from({ length: count() }, word),
        // Row by row in the file, column by column here.
        matrix: () => {
            const m = Array.from({ length: 16 }, number);
            if (!m.every(Number.isFinite)) throw new Error('not a placement');
            return m.map((_, k) => m[(k % 4) * 4 + (k >> 2)]);
        },
        attributes: () => {
            if (!byte()) return;
            for (let left = count(); left > 0; left--) {
                text(1);
                const from = view.getUint32(at, true);
                const type = String.fromCharCode(...segment.subarray(at + 4, at + 4 + Math.min(from, 40)));
                text(1);
                if (type === 'IntrinsicMetaTypeHString') text(2);
                else take(type === 'IntrinsicMetaTypebool' ? 1 : 8);
            }
        },
    };
}

// The ids of some classes' records that a record links to, in order. Its links
// aren't at fixed places, so every byte that could start one is tried.
function linksOf(segment, directory, id, ...classes) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const found = [];
    for (let at = directory.start(id) + 15; at + 9 <= directory.end(id); at++) {
        if (segment[at] !== 1 || view.getUint32(at + 5, true)) continue;
        const to = view.getUint32(at + 1, true);
        if (classes.includes(directory.classOf(to))) { found.push(to); at += 8; }
    }
    return found;
}

// The GUIDs in lower case in a record, in order.
function guidsIn(segment, directory, id) {
    const found = [];
    const end = directory.end(id);
    for (let at = directory.start(id) + 15; at + 72 <= end; at++) {
        if (segment[at + 1] || segment[at + 16] !== 0x2d || segment[at + 26] !== 0x2d) continue;
        const text = utf16.decode(segment.subarray(at, at + 72));
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(text)) continue;
        found.push(text);
        at += 71;
    }
    return found;
}

// The sides of a joint or a constraint: each a path to a part, and for some a
// frame in that part's coordinates.
const readEnds = (read, framed) => Array.from({ length: Math.min(read.word(), MOST) }, () => {
    const frame = framed && !read.byte() ? read.matrix() : STILL;
    const linked = read.links();
    read.skip(1);
    const path = read.words();
    read.link();
    return { frame, path, linked: linked.length === path.length ? linked : null, start: read.links()[0] ?? null };
});

function readJoint(segment, directory, id) {
    const from = directory.start(id);
    const read = reader(segment, from + 20, directory.end(id));
    const along = read.numbered();
    read.attributes();
    const ways = [];
    const limits = {};
    for (let way = 0; way < 6; way++) {
        if (!read.links().length) continue;
        ways.push(way);
        const [max, min] = [read.byte(), read.byte()];
        read.skip(10);
        const range = [read.number(), read.number()];
        read.skip(12);
        limits[way] = [min ? range[1] : null, max ? range[0] : null];
    }
    const kind = read.word();
    read.skip(1);
    const number = read.word();
    read.skip(1);
    const sides = readEnds(read, true);
    return { id, along, ways, limits, group: kind === RIGID_GROUP, number, sides };
}

// A constraint between parts: its sides, and its rules. Each of those has the
// frames it ties, whose z is a plane's normal or a line's direction, in the
// coordinates of the parts its own sides lead to.
function readConstraint(segment, directory, id) {
    const read = reader(segment, directory.start(id) + 20, directory.end(id));
    const along = read.numbered();
    read.attributes();
    const members = read.links();
    read.link();
    read.skip(5);
    const sides = readEnds(read, true);
    const rules = members.map((member) => {
        const [own] = linksOf(segment, directory, member, ...TIED.keys());
        const kind = directory.classOf(own);
        const from = directory.start(own);
        const what = reader(segment, from + 21, directory.end(own)).word();
        const rest = reader(segment, from + (TIED.get(kind) ?? 0), directory.end(own));
        // A point on each, where it was picked.
        rest.skip(24 * Math.min(rest.word(), MOST));
        rest.skip(4);
        rest.words();
        const frames = Array.from({ length: Math.min(rest.word(), MOST) }, () => (rest.byte() ? STILL : rest.matrix()));
        rest.skip(4);
        return { kind, what, frames, sides: readEnds(rest, false) };
    });
    return { id, along, sides, rules };
}

// Finds which occurrences the paths of the joints' sides are, which are given
// as numbers: `occurrences` is each side's path as ids, where it is found.
function resolvePaths(segment, directory, joints) {
    const sides = joints.flatMap(({ along, sides: own }) => {
        const listed = new Set(along);
        return own.map((side) => ({ along: listed, side }));
    });
    // What each component holds, and which component each occurrence is of.
    const components = directory.of(COMPONENT).slice().sort((a, b) => a - b);
    const holds = new Map();
    for (const id of directory.of(HELD)) {
        const owner = components.findLast((component) => component < id);
        if (owner !== undefined) holds.set(owner, linksOf(segment, directory, id, OCCURRENCE));
    }
    const byGuid = new Map();
    const componentOf = new Map();
    for (const id of directory.of(OCCURRENCE)) {
        componentOf.set(id, linksOf(segment, directory, id, COMPONENT)[0]);
        byGuid.set(guidsIn(segment, directory, id)[1], id);
    }
    // A number means the same occurrence in every joint. Those inside a linked
    // design are that design's own.
    const numbers = new Map();
    const taken = new Set();
    const linkIn = (ids) => ids.findIndex((id) => id < 0 || componentOf.get(id) === undefined);
    const keyOf = (ids, number) => { const k = linkIn(ids); return k < 0 ? number : `${ids[k]} ${number}`; };
    const learn = (key, id) => { numbers.set(key, id); taken.add(id); };
    for (const { side } of sides) if (side.linked) side.path.forEach((number, k) => learn(keyOf(side.linked.slice(0, k), number), side.linked[k]));
    // What could be next after `ids`: what is in the last of them, on the
    // joint's list, and has no number yet.
    const choices = (along, ids) => (linkIn(ids) < 0 ? (holds.get(componentOf.get(ids.at(-1))) || []).filter((id) => along.has(id)) : [...along].filter((id) => id < 0))
        .filter((id) => !taken.has(id));
    // The outermost is known by the GUID in what was picked, and each one
    // after it by being in the one before and on this joint's list. Where
    // several are, another joint can tell which has the number.
    let open = sides;
    const follow = () => {
        for (const { along, side } of open) {
            const ids = [];
            for (const [k, number] of side.path.entries()) {
                const key = keyOf(ids, number);
                let next = numbers.get(key);
                if (next === undefined && !k && along.has(byGuid.get(side.guid))) next = byGuid.get(side.guid);
                if (next === undefined && k) {
                    const inside = choices(along, ids);
                    if (inside.length === 1) [next] = inside;
                }
                if (next === undefined) break;
                learn(key, next);
                ids.push(next);
            }
            side.known = ids;
            if (ids.length === side.path.length) side.occurrences = ids;
        }
        open = open.filter(({ side }) => !side.occurrences);
    };
    // If none does, they are taken in order when there are as many as there
    // are numbers, since both are given out as occurrences are made. A few can
    // be mixed up that way, but only with others that this joint holds too.
    const pair = () => {
        const waiting = new Map();
        for (const { along, side: { known, path } } of open) {
            if (!known.length) continue;
            if (!waiting.has(along)) waiting.set(along, new Map());
            const own = waiting.get(along);
            // What is in what isn't known in a linked design, so there all
            // its numbers are taken together.
            const link = linkIn(known);
            const under = link < 0 ? known.at(-1) : known[link];
            if (!own.has(under)) own.set(under, { along, known, unknown: new Set() });
            for (const number of link < 0 ? [path[known.length]] : path.slice(link + 1)) own.get(under).unknown.add(number);
        }
        for (const { along, known, unknown } of [...waiting.values()].flatMap((own) => [...own.values()])) {
            const inside = choices(along, known).sort((a, b) => Math.abs(a) - Math.abs(b));
            const left = [...unknown].filter((number) => !numbers.has(keyOf(known, number))).sort((a, b) => a - b);
            if (left.length && inside.length === left.length) left.forEach((number, k) => learn(keyOf(known, number), inside[k]));
        }
    };
    for (let before = -1; open.length && before !== numbers.size;) {
        for (let left = -1; left !== numbers.size;) { left = numbers.size; follow(); }
        before = numbers.size;
        pair();
    }
    for (const { side } of sides) side.occurrences &&= side.occurrences.map(Math.abs);
}

// An assembly's joints as its own file has them. Null when it has none, or they
// can't be read.
export function readJoints(segment, directory) {
    if (!directory || directory.versionOf(JOINT) !== JOINT_VERSION) return null;
    // The GUID of the outermost occurrence of each side, in what was picked.
    const nameSides = (step, sides, from = 0) => {
        const picked = linksOf(segment, directory, step, SIDE).slice(from);
        sides.forEach((side, k) => {
            const [tracking] = picked[k] === undefined ? [] : linksOf(segment, directory, picked[k], TRACKING);
            const [tracked] = tracking === undefined ? [] : linksOf(segment, directory, tracking, TRACKED);
            side.guid = tracked === undefined ? null : guidsIn(segment, directory, tracked)[0];
        });
    };
    const joints = [];
    for (const guid of JOINT_STEPS) {
        for (const id of directory.of(guid)) {
            const [own] = linksOf(segment, directory, id, JOINT);
            if (own === undefined) continue;
            try {
                const joint = readJoint(segment, directory, own);
                nameSides(id, joint.sides, guid === AS_BUILT ? 1 : 0);
                // By the number Fusion has for it, which isn't its step's.
                const title = joint.group ? 'Rigid Group' : guid === AS_BUILT ? 'As-Built Joint' : 'Joint';
                joints.push({ ...joint, name: `${title} ${joint.number}` });
            } catch { /* laid out some other way */ }
        }
    }
    const constraints = [];
    for (const id of directory.of(CONSTRAINT_STEP)) {
        const [own] = linksOf(segment, directory, id, CONSTRAINT);
        if (own === undefined) continue;
        try {
            const constraint = readConstraint(segment, directory, own);
            nameSides(id, constraint.sides);
            const label = 'GeometricRelationship';
            const at = findUtf16(segment, label, directory.start(id), directory.end(id));
            const number = at < 0 ? '' : ` ${segment[at + label.length * 2] + segment[at + label.length * 2 + 1] * 256}`;
            constraints.push({ ...constraint, name: `Constraint${number}` });
        } catch { /* laid out some other way */ }
    }
    if (!joints.length && !constraints.length) return null;
    resolvePaths(segment, directory, [...joints, ...constraints, ...constraints.flatMap(({ along, rules }) => rules.map(({ sides }) => ({ along, sides })))]);
    const ties = [];
    for (const id of directory.of(LINK_STEP)) {
        const [own] = linksOf(segment, directory, id, MOTION_LINK);
        if (own === undefined) continue;
        try {
            const read = reader(segment, directory.start(own) + 20, directory.end(own));
            read.numbered();
            read.attributes();
            read.skip(4);
            const [first, second] = [read.link(), read.link()];
            read.skip(16);
            const reversed = read.byte();
            read.skip(5);
            const [one, other] = [read.number(), read.number()];
            ties.push({ first, second, ratio: (other / one) * (reversed ? -1 : 1) });
        } catch { /* laid out some other way */ }
    }
    // Which occurrences are held still in the component they are in.
    const held = new Map();
    for (const id of directory.of(OCCURRENCE)) {
        try {
            const read = reader(segment, directory.start(id) + 20, directory.end(id));
            read.numbered();
            read.attributes();
            held.set(id, read.byte() === 1);
        } catch { /* the root's own, which is laid out some other way */ }
    }
    return { joints, constraints, ties, held, root: Math.min(...directory.of(COMPONENT)) };
}

// What a rule of a constraint ties, where its two parts were drawn, as
// freedomOf takes it. Null where it isn't known, or doesn't hold there: then
// something else has moved the parts since, and it can't be told what it does.
const CLOSE = 0.01;
function tieOf({ kind, what, frames }, [one, other]) {
    const placed = frames.map((frame, k) => {
        const m = multiply((k * 2 < frames.length ? one : other).matrix || STILL, frame);
        return { point: m.slice(12, 15), z: unit(m.slice(8, 11)) };
    });
    const [a, b] = [placed[0], placed[placed.length / 2]];
    if (!a || !b) return null;
    const level = Math.abs(dot(a.z, b.z)) > 0.9999;
    const apart = sub(b.point, a.point);
    if (kind === MIDDLE) {
        // Two planes on the first side, and two or one on the other, have the
        // same middle.
        const middle = (first, second) => (Math.abs(dot(first.z, second.z)) < 0.9 ? first
            : { point: scale(first.point.map((v, k) => v + second.point[k]), 0.5), z: unit(add(first.z, scale(second.z, Math.sign(dot(first.z, second.z))))) });
        if (placed.length !== 4) return null;
        const [here, there] = [middle(a, placed[1]), middle(b, placed[3])];
        const holds = Math.abs(dot(here.z, there.z)) > 0.999 && Math.abs(dot(sub(there.point, here.point), there.z)) < CLOSE * 10;
        return holds ? { kind: 'planes', ...there } : null;
    }
    if (kind === ANGLE) return level ? { kind: 'parallel', ...a } : { kind: 'angle', ...a, across: b.z };
    if (what === AXES) return level && length(cross(apart, a.z)) < CLOSE ? { kind: 'axes', ...a } : null;
    if (what === PLANES) return level ? { kind: 'planes', ...a } : null;
    if (what === AXIS_AND_PLANE) {
        // Either can be the line, but only the first has been met as it.
        return Math.abs(dot(a.z, b.z)) < 1e-3 ? { kind: 'along', ...a, across: b.z, line: 0 } : null;
    }
    return null;
}

// Sets of numbers that are joined two at a time.
function groups(count) {
    const up = Array.from({ length: count }, (_, k) => k);
    const of = (k) => { while (up[k] !== k) k = up[k] = up[up[k]]; return k; };
    return { of, join: (a, b) => { up[of(a)] = of(b); } };
}

// What some constraints do, as joints. All that holds two groups of fixed parts
// together is taken as one, joints as well: a few constraints on different
// parts of two groups can leave them no way to move.
function followTies(ties, joints, fixed) {
    const made = [];
    const size = Math.max(1, ...ties.map(({ tie }) => length(sub(tie.point, ties[0].tie.point))));
    const freedom = (some, others = []) => freedomOf(some.map(({ tie }) => tie), others, size);
    const between = () => {
        const pairs = new Map();
        const pairOf = (a, b) => {
            const key = [fixed.of(a), fixed.of(b)].sort((x, y) => x - y).join('/');
            if (!pairs.has(key)) pairs.set(key, { ties: [], joints: [] });
            return pairs.get(key);
        };
        for (const one of ties) if (fixed.of(one.a) !== fixed.of(one.b)) pairOf(one.a, one.b).ties.push(one);
        for (const one of joints) if (fixed.of(one.a || 0) !== fixed.of(one.b || 0)) pairOf(one.a || 0, one.b || 0).joints.push(one);
        return [...pairs.values()].filter((pair) => pair.ties.length);
    };
    const add = (some, joint) => {
        // A line along a plane is on the second part, and the plane on the first.
        const { a, b } = some.find(({ tie }) => tie === joint.pin) || some[0];
        made.push({ name: [...new Set(some.map(({ name }) => name))].join(', '), type: joint.type, a: b || null, b: a || null, origin: joint.origin, x: joint.x, z: joint.z });
    };
    return {
        made,
        // Fixes those that can't move. Each two may leave others no way to either.
        tighten() {
            for (let found = true; found;) {
                found = false;
                for (const { ties: some, joints: others } of between()) {
                    if (fixed.of(some[0].a) === fixed.of(some[0].b) || freedom(some, others).ways) continue;
                    add(some, { type: 'fastened', origin: some[0].tie.point, x: [1, 0, 0], z: [0, 0, 1] });
                    fixed.join(some[0].a, some[0].b);
                    found = true;
                }
            }
        },
        // Whether a part has nothing but constraints to one other, and they let
        // it move off.
        slips(k, parent) {
            const [own, other] = [fixed.of(k), fixed.of(parent)];
            const at = (one) => [fixed.of(one.a || 0), fixed.of(one.b || 0)];
            const apart = [...ties, ...joints].filter((one) => { const [a, b] = at(one); return a !== b && (a === own || b === own); });
            if (own === other || !apart.length || !apart.every((one) => one.tie && at(one).includes(other))) return false;
            return freedom(apart).moves > 0;
        },
        // The joints for what can still move.
        rest() {
            for (const { ties: some, joints: others } of between()) {
                // Those that take nothing away from the joints already there add nothing.
                if (others.length && freedom(some, others).ways === freedom([], others).ways) continue;
                const { joint } = freedom(some);
                if (joint) { add(some, joint); continue; }
                // One by one, those that are a joint by themselves.
                for (const one of some) {
                    const alone = freedom([one]).joint;
                    if (alone) add([one], alone);
                }
            }
        },
    };
}

// Joins an assembly's components as its joints say, once they are all where
// they belong. `sets` has each design's joints with the occurrences that lead
// to it, for a linked one; `way` gives the occurrences that lead to a
// component, and its id. Gives { joints, relations, grounded, carried }.
export function joinComponents(components, sets, way) {
    const ways = components.map(way);
    const byChain = new Map();
    ways.forEach(({ chain }, k) => { if (!byChain.has(chain.join('/'))) byChain.set(chain.join('/'), k); });
    const starts = (chain, prefix) => prefix.every((id, k) => chain[k] === id);
    const joints = [];
    const relations = [];
    // Parts that a joint moves, rather than holds something else to.
    const moved = new Set();
    // What constraints tie, as { name, a, b, tie }.
    const ties = [];
    // Where the paths of some sides start, for each copy of the component that
    // they start in, and the component at the end of one.
    const basesOf = (read, base, from) => (from === null || from === read.root ? [base] : ways.filter(({ id, chain }) => id === from && starts(chain, base)).map(({ chain }) => chain));
    const endOf = (start, { occurrences }) => (occurrences ? byChain.get([...start, ...occurrences].join('/')) : undefined);
    for (const { chain: base, read } of sets) {
        const placed = new Map();
        for (const joint of read.joints) {
            for (const start of basesOf(read, base, joint.sides[0]?.start ?? null)) {
                const ends = joint.sides.map((side) => {
                    const k = endOf(start, side);
                    return k === undefined ? null : { k, frame: multiply(components[k].matrix || STILL, side.frame) };
                });
                const known = ends.filter(Boolean);
                // The root component is the ground.
                const add = (type, one, other, more = {}) => joints.push({
                    name: joint.name, type, a: one.k || null, b: other.k || null,
                    origin: one.frame.slice(12, 15), x: one.frame.slice(0, 3), z: one.frame.slice(8, 11), ...more,
                });
                if (joint.group) {
                    for (const end of known.slice(1)) add('fastened', known[0], end);
                    continue;
                }
                if (joint.sides.length !== 2 || known.length !== 2 || known[0].k === known[1].k) continue;
                const type = KINDS.get(joint.ways.join()) || 'other';
                // How far a joint has moved is the first side's place seen
                // from the second.
                const [first, second] = known;
                const now = multiply(undo(second.frame), first.frame);
                const range = (limits, value) => (limits && limits.some((v) => v !== null)
                    ? [limits[0] === null ? null : Math.min(0, limits[0] - value), limits[1] === null ? null : Math.max(0, limits[1] - value)] : null);
                const turn = range(joint.limits[2], Math.atan2(now[1] - now[4], now[0] + now[5]));
                const slide = range(joint.limits[5], now[14]);
                placed.set(joint.id, joints.length);
                add(type, second, first, {
                    ...(type === 'other' ? { label: 'A joint not followed here' } : {}),
                    ...(turn || slide ? { limits: { turn, slide } } : {}),
                });
                if (type !== 'fastened') moved.add(first.k);
            }
        }
        for (const { name, rules } of read.constraints) {
            for (const rule of rules) {
                if (rule.sides.length !== 2) continue;
                for (const start of basesOf(read, base, rule.sides[0].start)) {
                    const [a, b] = rule.sides.map((side) => endOf(start, side));
                    if (a === undefined || b === undefined || a === b) continue;
                    const tie = tieOf(rule, [components[a], components[b]]);
                    if (tie) ties.push({ name, a, b, tie });
                }
            }
        }
        for (const { first, second, ratio } of read.ties) {
            const [one, other] = [placed.get(first), placed.get(second)];
            if (one === undefined || other === undefined || !Number.isFinite(ratio) || !ratio) continue;
            const slides = (k) => joints[k].type === 'slider';
            const kind = slides(one) && slides(other) ? 'linear' : slides(one) || slides(other) ? 'rack' : 'gear';
            relations.push({ kind, first: one, second: other, ratio, ...(kind === 'rack' ? { length: 2 * Math.PI * (slides(one) ? 1 / ratio : ratio) } : {}) });
        }
    }
    // A part held still in its component goes where that goes.
    const grounded = [];
    const carried = [];
    // Which parts are joined in some way, and which can't move against one
    // another. The root component is the ground.
    const joined = groups(components.length);
    const fixed = groups(components.length);
    for (const { type, a, b } of joints) {
        joined.join(a || 0, b || 0);
        if (type === 'fastened') fixed.join(a || 0, b || 0);
    }
    for (const { a, b } of ties) joined.join(a, b);
    const carry = (k, parent) => {
        if (parent) carried.push([k, parent]);
        else grounded.push(k);
        joined.join(k, parent);
        fixed.join(k, parent);
    };
    const loose = [];
    for (let k = 1; k < components.length; k++) {
        const { chain } = ways[k];
        const own = sets.filter(({ chain: base }) => base.length < chain.length && starts(chain, base)).sort((a, b) => b.chain.length - a.chain.length)[0];
        const parent = components[k].parent || 0;
        if (own?.read.held.get(chain.at(-1))) carry(k, parent);
        else if (parent) loose.push(k);
    }
    const following = followTies(ties, joints, fixed);
    following.tighten();
    // One that isn't held is free to be dragged out of it in Fusion. Here it
    // goes along, unless something already ties it to its component some way.
    // If all it has is a constraint that lets it slip out, that would leave it
    // behind, so then it goes along as well.
    for (const k of [...loose.filter((one) => !moved.has(one)), ...loose.filter((one) => moved.has(one))]) {
        const { parent } = components[k];
        if (joined.of(k) === joined.of(parent) && !following.slips(k, parent)) continue;
        carry(k, parent);
        following.tighten();
    }
    following.rest();
    joints.push(...following.made);
    // With nothing held still, the first part is.
    if (joints.length && !grounded.length && !joints.some(({ a, b }) => a === null || b === null)) {
        const first = components.findIndex((component, k) => k && !component.parent);
        if (first > 0) grounded.push(first);
    }
    return { joints, relations, grounded, carried };
}
