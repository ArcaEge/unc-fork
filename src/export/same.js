// Tells whether two parts are the same but for where they are. An assembly can
// have one screw a hundred times, and a STEP file needs its shape only once.

import { cross, dot, length, scale, sub, unit } from '../core/vectors.js';

// How far off a point can be, in centimetres, and still be the same one: a
// hundredth of what the file says it is right to. Triangles are only known to
// about seven digits, so theirs go by how far out they are too.
const NEAR = 1e-6;
const NEAR_MESH = 2e-5;
const DIGITS = 5e-7;

// What a body's shape is told by: `key`, which only like ones share, and its
// points, directions and other numbers in the order they come. (One read twice,
// or brought in twice, has them in the same order.) One without a shape goes by
// its triangles.
export function measureOf({ shape, triangles }) {
    if (!shape) return { key: `mesh ${triangles.length}`, points: triangles, turns: [], numbers: [], near: Math.max(NEAR_MESH, DIGITS * triangles.reduce((most, v) => Math.max(most, Math.abs(v)), 0)) };
    const points = [];
    const turns = [];
    const numbers = [];
    let hash = 0;
    const mix = (value) => { hash = (Math.imul(hash, 31) + value) | 0; };
    const add = (value, name) => {
        if (typeof value === 'number') numbers.push(value);
        else if (typeof value === 'string') for (let k = 0; k < value.length; k++) mix(value.charCodeAt(k));
        else if (!value || typeof value !== 'object') mix(value ? 2 : 1);
        else if (!Array.isArray(value)) for (const key of Object.keys(value)) add(value[key], key);
        else if (name === 'points' && typeof value[0]?.[0] === 'number') {
            mix(value.length);
            for (const [x, y, z, w] of value) { points.push(x, y, z); numbers.push(w); }
        } else if (name === 'centre' || name === 'point') points.push(value[0], value[1], value[2]);
        else if (typeof value[0] === 'number' && !SPANS.has(name)) turns.push(value[0], value[1], value[2]);
        else {
            mix(value.length);
            for (const one of value) add(one, name);
        }
    };
    for (const [x, y, z] of shape.vertices) points.push(x, y, z);
    for (const { a, b, from, to, curve } of shape.edges) { mix(a); mix(b); numbers.push(from, to); add(curve); }
    for (const { lump, faces } of shape.shells) {
        mix(lump);
        mix(faces.length);
        for (const { reversed, surface, loops } of faces) {
            add(reversed);
            add(surface);
            for (const loop of loops) { mix(loop.length); for (const { edge, backwards } of loop) mix(edge * 2 + (backwards ? 1 : 0)); }
        }
    }
    const count = [shape.vertices, shape.edges, shape.shells, points, turns, numbers].map((list) => list.length).join();
    return { key: `${count} ${hash}`, points: Float64Array.from(points), turns: Float64Array.from(turns), numbers: Float64Array.from(numbers), near: NEAR };
}
// The lists of numbers that are no direction, though they can have three.
const SPANS = new Set(['knots', 'degrees']);

const at = (list, k) => [list[k], list[k + 1], list[k + 2]];

// The move that puts the first of two parts, lists of measures with the same
// keys, where the second is: { turn, shift }, the turn as where it puts x, y
// and z. Null where they aren't the same, or one is the other's mirror image.
export function moveBetween(first, second) {
    for (let k = 0; k < first.length; k++) {
        const [a, b] = [first[k].numbers, second[k].numbers];
        for (let j = 0; j < a.length; j++) if (!(Math.abs(a[j] - b[j]) <= 1e-8 * Math.max(1, Math.abs(a[j])))) return null;
    }
    // Three points far from each other in the first say how it is turned, and
    // the same three in the second. Where they are all on one line, a direction
    // does for the third; and where nothing says, it is round.
    const marks = marksOf(first);
    const [from, to] = [frameAt(first, marks), frameAt(second, marks)];
    const turn = [0, 1, 2].map((k) => [0, 1, 2].map((j) => from.axes.reduce((sum, axis, n) => sum + axis[k] * to.axes[n][j], 0)));
    const turned = (p) => [0, 1, 2].map((j) => p[0] * turn[0][j] + p[1] * turn[1][j] + p[2] * turn[2][j]);
    const shift = sub(to.origin, turned(from.origin));
    for (let n = 0; n < first.length; n++) {
        for (const [list, moved, most] of [['points', shift, Math.max(first[n].near, second[n].near)], ['turns', [0, 0, 0], NEAR]]) {
            const [a, b] = [first[n][list], second[n][list]];
            for (let k = 0; k < a.length; k += 3) {
                const p = turned(at(a, k));
                for (let j = 0; j < 3; j++) if (!(Math.abs(p[j] + moved[j] - b[k + j]) <= most)) return null;
            }
        }
    }
    return { turn, shift };
}

const found = new WeakMap();
function marksOf(measures) {
    if (found.has(measures)) return found.get(measures);
    const furthest = (list, away) => {
        let best = null;
        let most = 1e-3;
        measures.forEach((measure, n) => {
            for (let k = 0; k < measure[list].length; k += 3) {
                const far = away(at(measure[list], k));
                if (far > most) { most = far; best = { list, n, k }; }
            }
        });
        return best;
    };
    const n = measures.findIndex(({ points }) => points.length);
    const start = n < 0 ? null : { list: 'points', n, k: 0 };
    const origin = start ? at(measures[n].points, 0) : [0, 0, 0];
    const along = furthest('points', (p) => length(sub(p, origin))) || furthest('turns', length);
    let across = null;
    if (along) {
        const way = unit(ofMark(measures, along, origin));
        const off = (v) => length(cross(way, v));
        across = furthest('points', (p) => off(sub(p, origin))) || furthest('turns', (v) => (length(v) > 1e-9 ? off(unit(v)) : 0));
    }
    const marks = { start, along, across };
    found.set(measures, marks);
    return marks;
}
const ofMark = (measures, { list, n, k }, origin) => (list === 'points' ? sub(at(measures[n].points, k), origin) : at(measures[n].turns, k));

function frameAt(measures, { start, along, across }) {
    const origin = start ? at(measures[start.n].points, start.k) : [0, 0, 0];
    if (!along) return { origin, axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] };
    const x = unit(ofMark(measures, along, origin));
    const side = across ? ofMark(measures, across, origin) : Math.abs(x[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const y = unit(sub(side, scale(x, dot(side, x))));
    return { origin, axes: [x, y, cross(x, y)] };
}
