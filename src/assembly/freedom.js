// What some ties between two parts leave them free to do, as one joint.
//
// A tie is { kind, point, z } with a line's direction or a plane's normal as z,
// where the parts were drawn:
//
//   axes:     two lines on one another
//   planes:   two planes, side by side or a distance apart
//   along:    a line at a distance from a plane, whose normal is `across`
//   parallel: two directions that stay parallel
//   angle:    two directions, z and `across`, at an angle that stays
//
// Each says which small motions of one part against the other it doesn't let
// happen, as rows over a turn (about the origin) and a move. What is left when
// all are taken together is a turn, a slide, some of both or nothing.

import { add, cross, dot, length, scale, sub, unit } from '../core/vectors.js';

// Below this a number is nothing: places are only good to six digits or so.
const NOTHING = 1e-4;

const sideways = (z) => {
    const one = unit(cross(z, Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    return [one, cross(z, one)];
};
// No move at `point` along n, and no turn about n.
const still = (n, point) => [...cross(point, n), ...n];
const level = (n) => [...n, 0, 0, 0];

function rowsOf({ kind, point, z, across }) {
    switch (kind) {
        case 'axes': return sideways(z).flatMap((n) => [still(n, point), level(n)]);
        case 'planes': return [still(z, point), ...sideways(z).map(level)];
        case 'along': return [still(across, point), level(cross(z, across))];
        case 'parallel': return sideways(z).map(level);
        case 'angle': return [level(unit(cross(z, across)))];
        default: return [];
    }
}

// The same for a joint, by its frame.
function rowsOfJoint({ type, origin, x, z }) {
    const y = cross(z, x);
    const [move, turn] = {
        fastened: [[x, y, z], [x, y, z]], revolute: [[x, y, z], [x, y]], slider: [[x, y], [x, y, z]], cylindrical: [[x, y], [x, y]],
        pinSlot: [[y, z], [x, y]], planar: [[z], [x, y]], ball: [[x, y, z], []],
    }[type] || [[], []];
    return [...move.map((n) => still(n, origin)), ...turn.map(level)];
}

const inner = (a, b) => a.reduce((sum, v, k) => sum + v * b[k], 0);

// Adds a row to some that are square to one another, if it says anything new.
function append(rows, row) {
    let left = row;
    // Twice, as once can leave some of it behind.
    for (let k = 0; k < 2; k++) for (const other of rows) { const along = inner(left, other); left = left.map((v, j) => v - along * other[j]); }
    const size = Math.sqrt(inner(left, left));
    if (size > NOTHING * Math.max(1, Math.sqrt(inner(row, row)))) rows.push(left.map((v) => v / size));
}

// The motions that some ties and joints leave between two parts: how many ways
// in all, how many `moves` without a turn, and `joint`, the
// { type, origin, x, z } that lets exactly those happen, or null where no one
// joint does. One with a line along a plane has `pin`, the tie whose line it
// is. `size` is about how big the parts are.
export function freedomOf(ties, joints = [], size = 1) {
    // Lengths are counted in sizes, so that they weigh as turns do.
    const middle = ties[0]?.point || joints[0]?.origin || [0, 0, 0];
    const near = (p) => scale(sub(p, middle), 1 / size);
    const held = [];
    for (const tie of ties) for (const row of rowsOf({ ...tie, point: near(tie.point) })) append(held, row);
    for (const joint of joints) for (const row of rowsOfJoint({ ...joint, origin: near(joint.origin) })) append(held, row);
    const free = held.slice();
    for (let k = 0; k < 6; k++) append(free, [0, 1, 2, 3, 4, 5].map((j) => (j === k ? 1 : 0)));
    const ways = free.slice(held.length);
    let joint = named(ways);
    joint &&= { ...joint, origin: add(scale(joint.origin, size), middle) };
    // The rows only say what can start to move. A line kept at a distance from
    // a plane is a pin in a slot when it is what the part turns about, which is
    // then where the pin is. Anywhere else it stops the turn a little further
    // on, unless the parts don't turn at all.
    const lines = ties.filter((tie) => tie.kind === 'along');
    if (joint && lines.length && !['fastened', 'slider'].includes(joint.type)) {
        const pin = lines.find((tie) => Math.abs(dot(tie.z, joint.z)) > 1 - NOTHING);
        const alone = lines.every((tie) => pin && Math.abs(dot(tie.z, pin.z)) > 1 - NOTHING && length(cross(sub(tie.point, pin.point), pin.z)) < NOTHING * size);
        if (joint.type === 'pinSlot' && alone) joint = { ...joint, origin: pin.point.slice(), pin };
        else if (!alone || length(cross(sub(joint.origin, pin.point), joint.z)) > NOTHING * size) joint = null;
    }
    // One tie that no usual joint does is a joint of its own.
    if (!joint && !joints.length && ties.length === 1 && (ties[0].kind === 'along' || ties[0].kind === 'parallel')) {
        const [pin] = ties;
        joint = { type: pin.kind, origin: pin.point.slice(), z: pin.z, x: pin.across || sideways(pin.z)[0], pin };
    }
    // Moves alone are what is left once all turns are held.
    for (let k = 0; k < 3; k++) append(held, level([0, 1, 2].map((j) => (j === k ? 1 : 0))));
    return { ways: ways.length, moves: 6 - held.length, joint };
}

function named(ways) {
    if (!ways.length) return { type: 'fastened', origin: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] };
    // The turns apart from the moves: moves alone are what is left of the
    // motions once each has the turns of the others taken off.
    const turns = [];
    const moves = [];
    const rest = ways.map((way) => way.slice());
    while (rest.length) {
        const sizes = rest.map((way) => length(way.slice(0, 3)));
        const k = sizes.indexOf(Math.max(...sizes));
        const [way] = rest.splice(k, 1);
        if (sizes[k] <= NOTHING) { append(moves, way.slice(3)); continue; }
        const one = way.map((v) => v / sizes[k]);
        turns.push(one);
        for (const other of rest) {
            const along = dot(other.slice(0, 3), one.slice(0, 3));
            one.forEach((v, j) => { other[j] -= along * v; });
        }
    }
    const frame = (type, z, x = sideways(z)[0], origin = [0, 0, 0]) => ({ type, origin, x, z });
    if (!turns.length) return moves.length === 1 ? frame('slider', moves[0]) : null;
    if (turns.length === 3) {
        if (moves.length) return null;
        // Where nothing moves: v + w × p = 0 for each of the turns.
        const [a, b, c] = turns;
        const p = scale(add(add(cross(a.slice(0, 3), a.slice(3)), cross(b.slice(0, 3), b.slice(3))), cross(c.slice(0, 3), c.slice(3))), 0.5);
        const stays = turns.every((way) => length(add(way.slice(3), cross(way.slice(0, 3), p))) < NOTHING * 10);
        return stays ? frame('ball', [0, 0, 1], [1, 0, 0], p) : null;
    }
    if (turns.length !== 1) return null;
    const z = turns[0].slice(0, 3);
    let v = turns[0].slice(3);
    for (const move of moves) v = sub(v, scale(move, dot(v, move)));
    // One that moves along as it turns is a screw.
    if (Math.abs(dot(v, z)) > NOTHING) return null;
    const origin = cross(z, v);
    if (!moves.length) return frame('revolute', z, undefined, origin);
    const along = moves.map((move) => Math.abs(dot(move, z)));
    if (moves.length === 1 && along[0] > 1 - NOTHING) return frame('cylindrical', z, undefined, origin);
    if (along.some((part) => part > NOTHING)) return null;
    return moves.length === 1 ? frame('pinSlot', z, moves[0], origin) : moves.length === 2 ? frame('planar', z, undefined, origin) : null;
}
