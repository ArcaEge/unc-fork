// The room between two parts, side by side: what a person checks to see
// whether a peg fits its hole, or a lid its box.

import { add, at, cross, dot, length, scale, sub, unit } from '../core/vectors.js';
import { clearanceOf, clearancePart } from '../kernels/shared.js';

// Gaps that are the same but for rounding, in centimetres (0.2 micron), and
// the cosine of an angle that two directions count as one within (3 degrees).
const SAME = 2e-5;
const ALONG = 0.9986;
// How short the mean of the ways out from a curved side has to be for it to go
// round: 1 when they all go one way, 0.64 half way round and 0 all round.
const ROUND = 0.5;
// Flat sides that each turn less than this from the next (24 degrees), three of
// them or more, are a curve that the file only has as flat pieces.
const BENT = 0.9135;

const LOOK = 10;
const place = (looks, k) => at(looks, k * LOOK + 1);
const way = (looks, k) => at(looks, k * LOOK + 4);

// The box around a part's bodies: its corners, its middle and its size.
export function boxOf(bodies) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const { triangles, matrix: m } of bodies) {
        for (let k = 0; k + 2 < triangles.length; k += 3) {
            const [x, y, z] = [triangles[k], triangles[k + 1], triangles[k + 2]];
            for (let a = 0; a < 3; a++) {
                const value = m ? m[a] * x + m[4 + a] * y + m[8 + a] * z + m[12 + a] : [x, y, z][a];
                if (value < min[a]) min[a] = value;
                if (value > max[a]) max[a] = value;
            }
        }
    }
    return { min, max, middle: scale(add(min, max), 0.5), size: length(sub(max, min)) };
}
// Whether a part is in the other, such as a peg in a plate or a lid in a box:
// smaller, with its middle within the other's box.
const isInside = (one, two) => one.size < two.size && one.middle.every((v, a) => v >= two.min[a] && v <= two.max[a]);

// Whether two faces lie on the same round surface, as the two halves of a hole
// often do.
function sameRound(a, b) {
    if (a === b) return true;
    if (a.kind !== b.kind || a.hole !== b.hole) return false;
    if (a.kind === 'cylinder') {
        return Math.abs(a.radius - b.radius) < SAME * 10 && Math.abs(dot(a.axis, b.axis)) > 0.999999
            && length(cross(sub(b.point, a.point), a.axis)) < SAME * 10;
    }
    return a.kind === 'sphere' && Math.abs(a.radius - b.radius) < SAME * 10 && length(sub(a.point, b.point)) < SAME * 10;
}

// The gaps between two parts, each a list of bodies as
// { triangles, matrix, faceStarts, faceSurfaces }, on every side where they
// face each other. Gives:
//
// - `gap`: the smallest there is, less than 0 for how deep they overlap, or
//   null where there is nothing to measure; `pair`: where it is, a point on
//   the first part and one on the second
// - `inner`: which of the two (0 or 1) the sides are seen from: the second
//   where it is in the first, else the first
// - `sides`, the tightest first: { kind, direction, smallest, largest,
//   diameters }. A `flat` side has the `direction` that it is on; one that goes
//   `round`, such as a shaft in its hole, has the `diameters` of both, the
//   hole's last, where they are cylinders or balls; `curved` is all else that isn't flat.
//   `smallest` and `largest` are { gap, pair }
// - `close`: for each part { points, gaps }, the triangles of it that are
//   nearer to the other than `within`, or inside it, and the gap at each of
//   their corners. With `steps`, the gaps where what is drawn of them changes
//   (such as where a colour ends), they are cut along those, and otherwise only
//   as fine as that needs
export function clearance(one, two, { within = 0, steps = [] } = {}) {
    const parts = [];
    try {
        for (const bodies of [one, two]) parts.push(clearancePart(bodies));
        return sorted(clearanceOf(...parts, { within, steps, detail: 1, reach: Infinity }), boxOf(one), boxOf(two));
    } finally {
        for (const part of parts) part.drop();
    }
}

// What was found of two parts as sides, given the boxes around them.
export function sorted({ nearer, faces, looks, close }, one, two) {
    const inner = isInside(two, one) ? 1 : 0;
    const count = looks.length / LOOK;
    const partOf = (k) => looks[k * LOOK + 9];
    // The two faces that look at each other, the inner part's first.
    const pairOf = (k) => {
        const [own, other] = [looks[k * LOOK + 7], looks[k * LOOK + 8]];
        return partOf(k) === inner ? [own, other] : [other, own];
    };
    // The way from the inner part to the other.
    const outward = (k) => (partOf(k) === inner ? way(looks, k) : scale(way(looks, k), -1));

    const flat = [];
    const curved = [];
    const groups = new Map();
    for (let k = 0; k < count; k++) {
        const [a, b] = pairOf(k);
        const [own, other] = [faces[inner][a], faces[1 - inner][b]];
        if (own.kind === 'plane' && other.kind === 'plane') {
            const direction = outward(k);
            let side = flat.find((one) => dot(one.direction, direction) > ALONG);
            if (!side) flat.push(side = { kind: 'flat', direction, looks: [] });
            side.looks.push(k);
            continue;
        }
        const key = a * faces[1 - inner].length + b;
        if (!groups.has(key)) {
            let group = curved.find((one) => sameRound(one.own, own) && sameRound(one.other, other));
            if (!group) curved.push(group = { own, other, looks: [], sum: [0, 0, 0] });
            groups.set(key, group);
        }
        const group = groups.get(key);
        group.looks.push(k);
        group.sum = add(group.sum, outward(k));
    }

    const gapOf = (k) => looks[k * LOOK];
    // A look as its gap and the two points, the first part's first.
    const shown = (k) => {
        const from = place(looks, k);
        const to = add(from, scale(way(looks, k), gapOf(k)));
        return { gap: gapOf(k), pair: partOf(k) === 0 ? [from, to] : [to, from] };
    };
    const sideOf = ({ looks: own, ...side }) => {
        let [least, most] = [Infinity, -Infinity];
        for (const k of own) { least = Math.min(least, gapOf(k)); most = Math.max(most, gapOf(k)); }
        // Of all the places with that gap, the one most in the middle of them.
        const middling = (gap) => {
            const same = own.filter((k) => Math.abs(gapOf(k) - gap) <= SAME);
            const middle = scale(same.reduce((sum, k) => add(sum, place(looks, k)), [0, 0, 0]), 1 / same.length);
            let best = same[0];
            let near = Infinity;
            for (const k of same) {
                const d = length(sub(place(looks, k), middle));
                if (d < near) { near = d; best = k; }
            }
            return shown(best);
        };
        return { ...side, smallest: middling(least), largest: middling(most) };
    };

    // The flat sides that are pieces of a curve go together.
    const waiting = new Set(flat);
    const sides = [];
    for (const first of flat) {
        if (!waiting.delete(first)) continue;
        const chain = [first];
        for (const one of chain) {
            for (const other of waiting) {
                if (dot(one.direction, other.direction) > BENT) { waiting.delete(other); chain.push(other); }
            }
        }
        if (chain.length < 3) { sides.push(...chain.map(sideOf)); continue; }
        const own = chain.flatMap((one) => one.looks);
        curved.push({ own: {}, other: { kind: null }, looks: own, sum: own.reduce((sum, k) => add(sum, outward(k)), [0, 0, 0]) });
    }
    const rest = [];
    for (const group of curved) {
        if (length(group.sum) / group.looks.length >= ROUND) { rest.push(...group.looks); continue; }
        const { own, other } = group;
        const sized = own.kind === other.kind && (own.kind === 'cylinder' || own.kind === 'sphere');
        // The peg's first, then the hole's.
        const diameters = sized ? [own.radius * 2, other.radius * 2] : null;
        if (sized && own.hole) diameters.reverse();
        sides.push(sideOf({ kind: 'round', direction: null, diameters, looks: group.looks }));
    }
    if (rest.length) sides.push(sideOf({ kind: 'curved', direction: null, looks: rest }));
    for (const side of sides) if (side.direction) side.direction = unit(side.direction);
    sides.sort((a, b) => a.smallest.gap - b.smallest.gap);
    const least = nearer || sides[0]?.smallest || null;
    return { gap: least?.gap ?? null, pair: least?.pair ?? null, inner, sides, close };
}
