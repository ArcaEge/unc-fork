// Triangles made into flat faces: corners at the same place are made one, and
// triangles side by side in one plane become a single face, so a box is six
// faces rather than twelve triangles.

import { add, cross, dot, length, scale, sub, unit } from '../core/vectors.js';

// Corners this close are the same one, in centimetres; and how far a corner
// can be off a face's plane.
const SAME = 1e-5;
const FLAT = 2e-5;
// How far off a side a corner can be and still count as on it.
const ON = 1e-4;
// How wide a gap between two faces' edges can be and still be closed.
const GAP = 0.02;

// `triangles` has nine numbers each. Gives { points, solids }, each solid its
// shells { closed, faces }, each face { normal, loops } with loops of places in
// `points`: the outer one first, all of them with the face on the left.
export function facets(triangles) {
    const welded = weld(triangles);
    const { points } = welded;
    const corners = wide(welded);
    const rings = joined(points, corners);
    const count = rings.length;
    // Which triangle has a side, each way (-1 for more than one).
    const key = (a, b) => a * points.length + b;
    const sides = new Map();
    rings.forEach((ring, t) => ring.forEach((a, k) => {
        const side = key(a, ring[(k + 1) % ring.length]);
        sides.set(side, sides.has(side) ? -1 : t);
    }));
    // The one triangle across a side, or -1.
    const across = (t, k) => {
        const [a, b] = [rings[t][k], rings[t][(k + 1) % rings[t].length]];
        const other = sides.get(key(b, a));
        return other === undefined || sides.get(key(a, b)) < 0 ? -1 : other;
    };
    const at = (t) => [0, 1, 2].map((k) => points[corners[t * 3 + k]]);
    const facing = Array.from({ length: count }, (_, t) => { const [a, b, c] = at(t); return cross(sub(b, a), sub(c, a)); });

    // Shells: triangles joined edge to edge.
    const shellOf = new Int32Array(count).fill(-1);
    const shells = [];
    for (let seed = 0; seed < count; seed++) {
        if (shellOf[seed] >= 0) continue;
        const members = [seed];
        shellOf[seed] = shells.length;
        let closed = true;
        for (let m = 0; m < members.length; m++) {
            for (let k = 0; k < rings[members[m]].length; k++) {
                const other = across(members[m], k);
                if (other < 0) closed = false;
                else if (shellOf[other] < 0) { shellOf[other] = shells.length; members.push(other); }
            }
        }
        shells.push({ members, closed });
    }

    // Faces, each grown from the biggest triangle left.
    const faceOf = new Int32Array(count).fill(-1);
    let made = 0;
    const facesOf = (members) => {
        const size = new Map(members.map((t) => [t, length(facing[t])]));
        const faces = [];
        for (const seed of [...members].sort((a, b) => size.get(b) - size.get(a))) {
            if (faceOf[seed] >= 0) continue;
            const normal = unit(facing[seed]);
            const offset = dot(normal, at(seed)[0]);
            const mine = [seed];
            faceOf[seed] = made;
            for (let m = 0; m < mine.length; m++) {
                for (let k = 0; k < rings[mine[m]].length; k++) {
                    const other = across(mine[m], k);
                    if (other < 0 || faceOf[other] >= 0 || dot(facing[other], normal) <= 0) continue;
                    if (at(other).some((p) => Math.abs(dot(p, normal) - offset) > FLAT)) continue;
                    faceOf[other] = made;
                    mine.push(other);
                }
            }
            const loops = loopsRound(mine, made, normal);
            // (A sliver folded on itself has nothing round it.)
            if (loops.length) faces.push({ normal, loops });
            made++;
        }
        return faces;
    };
    // The edges that only one side of is in the face, joined end to end.
    const loopsRound = (members, face, normal) => {
        const next = new Map();
        for (const t of members) {
            for (let k = 0; k < rings[t].length; k++) {
                const other = across(t, k);
                if (other >= 0 && faceOf[other] === face) continue;
                const a = rings[t][k];
                if (!next.has(a)) next.set(a, []);
                next.get(a).push(rings[t][(k + 1) % rings[t].length]);
            }
        }
        const loops = [];
        for (const start of next.keys()) {
            while (next.get(start).length) {
                const run = [start];
                const place = new Map([[start, 0]]);
                for (let p = next.get(start).pop(); ; p = next.get(p).pop()) {
                    // Back at a corner it has been to: a loop of its own.
                    if (place.has(p)) {
                        const loop = run.splice(place.get(p));
                        for (const q of loop) place.delete(q);
                        if (loop.length > 2) loops.push(loop);
                        if (!run.length) break;
                    }
                    place.set(p, run.length);
                    run.push(p);
                    if (!next.get(p)?.length) break;
                }
            }
        }
        const area = (loop) => dot(loop.reduce((sum, p, k) => add(sum, cross(points[p], points[loop[(k + 1) % loop.length]])), [0, 0, 0]), normal);
        return loops.sort((a, b) => area(b) - area(a));
    };

    const all = shells.map(({ members, closed }) => ({ closed, faces: facesOf(members), volume: volumeOf(members, at), box: boxOf(members, at) })).filter(({ faces }) => faces.length);
    // A closed shell facing inwards is a hole in the solid round it.
    const solids = all.filter(({ closed, volume }) => !closed || volume >= 0).map((shell) => [shell]);
    for (const hole of all.filter(({ closed, volume }) => closed && volume < 0)) {
        const round = solids.filter(([{ closed, box }]) => closed && [0, 1, 2].every((k) => box[k] <= hole.box[k] && box[k + 3] >= hole.box[k + 3])).sort(([a], [b]) => a.volume - b.volume)[0];
        if (round) round.push(hole);
        else solids.push([{ ...hole, faces: hole.faces.map(({ normal, loops }) => ({ normal: scale(normal, -1), loops: loops.map((loop) => [...loop].reverse()) })) }]);
    }
    return { points, solids };
}

// The corners of the triangles that aren't just a line. One that is lies in no
// plane that could be told, and joined() gives the triangle beside its longest
// side the corner there is on it.
function wide({ points, corners }) {
    const out = [];
    for (let k = 0; k < corners.length; k += 3) {
        const [a, b, c] = [0, 1, 2].map((j) => points[corners[k + j]]);
        const sides = [sub(b, a), sub(c, b), sub(a, c)];
        if (length(cross(sides[0], sides[2])) > 1e-10 * Math.max(...sides.map((side) => dot(side, side)))) out.push(corners[k], corners[k + 1], corners[k + 2]);
    }
    return out;
}

const volumeOf = (members, at) => {
    const [origin] = at(members[0]);
    return members.reduce((sum, t) => { const [a, b, c] = at(t).map((p) => sub(p, origin)); return sum + dot(a, cross(b, c)) / 6; }, 0);
};
const boxOf = (members, at) => {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const t of members) for (const p of at(t)) for (let k = 0; k < 3; k++) { box[k] = Math.min(box[k], p[k]); box[k + 3] = Math.max(box[k + 3], p[k]); }
    return box;
};

// The triangles as { points, corners }, three corners each, without the hair
// gaps there are where two faces cut the edge between them differently. Real
// openings stay. `from` says which triangle each was, or is beside.
export function mended(triangles) {
    const { points, corners, from } = weld(triangles);
    const rings = joined(points, corners);
    const out = { points, corners: [], from: [] };
    const put = (ring, whose) => {
        for (const three of ring.length === 3 ? [ring] : cut(ring, points)) {
            out.corners.push(...three);
            out.from.push(whose);
        }
    };
    rings.forEach((ring, t) => put(ring, from[t]));
    for (const { loop, beside } of gaps(out, points)) put(loop, out.from[beside]);
    return out;
}

// The hair gaps left, as loops of corners to fill, each with a triangle beside.
function gaps({ corners }, points) {
    const key = (a, b) => a * points.length + b;
    const sides = new Map();
    for (let k = 0; k < corners.length; k++) {
        const [a, b] = [corners[k], corners[k % 3 === 2 ? k - 2 : k + 1]];
        // Those that go one way cancel those that go the other.
        if (sides.has(key(b, a))) {
            const others = sides.get(key(b, a));
            others.pop();
            if (!others.length) sides.delete(key(b, a));
        } else if (sides.has(key(a, b))) sides.get(key(a, b)).push((k / 3) | 0);
        else sides.set(key(a, b), [(k / 3) | 0]);
    }
    // Followed backwards, so that what fills them faces the same way.
    const next = new Map();
    for (const [side, whose] of sides) {
        const [a, b] = [Math.floor(side / points.length), side % points.length];
        if (!next.has(b)) next.set(b, []);
        for (const t of whose) next.get(b).push([a, t]);
    }
    const found = [];
    for (const start of next.keys()) {
        while (next.get(start).length) {
            const run = [start];
            const place = new Map([[start, 0]]);
            let step = next.get(start).pop();
            while (step) {
                const [p, beside] = step;
                if (place.has(p)) {
                    const loop = run.splice(place.get(p));
                    for (const q of loop) place.delete(q);
                    if (loop.length > 2 && thin(loop.map((q) => points[q]))) found.push({ loop, beside });
                    if (!run.length) break;
                }
                place.set(p, run.length);
                run.push(p);
                step = next.get(p)?.pop();
            }
        }
    }
    return found;
}

const thin = (loop) => {
    const round = loop.reduce((sum, p, k) => sum + length(sub(loop[(k + 1) % loop.length], p)), 0);
    const area = loop.reduce((sum, p, k) => add(sum, cross(sub(p, loop[0]), sub(loop[(k + 1) % loop.length], loop[0]))), [0, 0, 0]);
    return length(area) / round < GAP;
};

// A triangle with more corners along its sides, as triangles: the roundest
// corner left is cut off each time.
function cut(ring, points) {
    const left = [...ring];
    const out = [];
    while (left.length > 3) {
        let best = 0;
        let most = -1;
        left.forEach((b, k) => {
            const [p, q, r] = [left[(k + left.length - 1) % left.length], b, left[(k + 1) % left.length]].map((at) => points[at]);
            const [u, v, w] = [sub(q, p), sub(r, q), sub(p, r)];
            const round = length(cross(u, v)) / (dot(u, u) + dot(v, v) + dot(w, w));
            // Not one that leaves the rest without any width.
            const rest = left.filter((_, j) => j !== k).map((at) => points[at]);
            const width = rest.reduce((sum, a, j) => add(sum, cross(sub(a, rest[0]), sub(rest[(j + 1) % rest.length], rest[0]))), [0, 0, 0]);
            const score = length(width) > 1e-14 ? round : round * 1e-6;
            if (score > most) { most = score; best = k; }
        });
        out.push([left[(best + left.length - 1) % left.length], left[best], left[(best + 1) % left.length]]);
        left.splice(best, 1);
    }
    return [...out, left];
}

// Each triangle's corners in turn, with any others that lie along its sides:
// where a face's edge is cut finer on one side than on the other, both sides
// then have the same corners.
function joined(points, corners) {
    const rings = Array.from({ length: corners.length / 3 }, (_, t) => [corners[t * 3], corners[t * 3 + 1], corners[t * 3 + 2]]);
    const key = (a, b) => a * points.length + b;
    const sides = new Set();
    for (const ring of rings) ring.forEach((a, k) => sides.add(key(a, ring[(k + 1) % 3])));
    const open = rings.flatMap((ring, t) => ring.map((a, k) => [t, a, ring[(k + 1) % 3]]).filter(([, a, b]) => !sides.has(key(b, a))));
    if (!open.length) return rings;
    // The corners on open sides, by where they are along the longest way.
    const loose = [...new Set(open.flatMap(([, a, b]) => [a, b]))];
    const reach = [0, 1, 2].map((k) => loose.reduce(([lo, hi], p) => [Math.min(lo, points[p][k]), Math.max(hi, points[p][k])], [Infinity, -Infinity]));
    const way = [0, 1, 2].sort((a, b) => (reach[b][1] - reach[b][0]) - (reach[a][1] - reach[a][0]))[0];
    loose.sort((a, b) => points[a][way] - points[b][way]);
    const from = (value) => { let [lo, hi] = [0, loose.length]; while (lo < hi) { const m = (lo + hi) >> 1; if (points[loose[m]][way] < value) lo = m + 1; else hi = m; } return lo; };
    for (const [t, a, b] of open) {
        const along = sub(points[b], points[a]);
        const size = dot(along, along);
        const on = [];
        const far = Math.max(points[a][way], points[b][way]) + ON;
        for (let m = from(Math.min(points[a][way], points[b][way]) - ON); m < loose.length && points[loose[m]][way] <= far; m++) {
            const p = loose[m];
            if (p === a || p === b) continue;
            const q = sub(points[p], points[a]);
            const s = dot(q, along) / size;
            if (s <= 0 || s >= 1 || length(sub(q, scale(along, s))) > ON) continue;
            on.push([s, p]);
        }
        if (on.length) rings[t].splice(rings[t].indexOf(a) + 1, 0, ...on.sort((p, q) => p[0] - q[0]).map(([, p]) => p));
    }
    return rings;
}

// The different corners, and which three each triangle has. One with two
// corners alike is left out, so `from` says which each was.
export function weld(triangles) {
    const points = [];
    const corners = [];
    const from = [];
    const cells = new Map();
    const placeOf = (x, y, z) => {
        const cell = [x, y, z].map((v) => v / (SAME * 4));
        // Which cells a corner near this one could be in: its own, and the one
        // next to it where it is near the side.
        const near = cell.map((v) => { const c = Math.floor(v); const part = v - c; return part < 0.25 ? [c, c - 1] : part > 0.75 ? [c, c + 1] : [c]; });
        for (const i of near[0]) for (const j of near[1]) for (const k of near[2]) {
            for (const at of cells.get(`${i},${j},${k}`) || []) {
                const p = points[at];
                if (Math.abs(p[0] - x) <= SAME && Math.abs(p[1] - y) <= SAME && Math.abs(p[2] - z) <= SAME) return at;
            }
        }
        const name = near.map(([c]) => c).join();
        if (!cells.has(name)) cells.set(name, []);
        cells.get(name).push(points.length);
        points.push([x, y, z]);
        return points.length - 1;
    };
    for (let k = 0; k + 8 < triangles.length; k += 9) {
        const [a, b, c] = [0, 3, 6].map((j) => placeOf(triangles[k + j], triangles[k + j + 1], triangles[k + j + 2]));
        if (a === b || b === c || c === a) continue;
        corners.push(a, b, c);
        from.push(k / 9);
    }
    return { points, corners, from };
}
