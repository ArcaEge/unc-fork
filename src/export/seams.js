// Gives round faces the edges that OpenCascade's own files have to have where a
// surface comes back to its start: a cylinder's side as one loop that goes round
// one end, along the seam, round the other and back. Most other programs leave
// them out. An edge that goes over the seam is cut there, for both its faces.

import { withoutSeam } from './plain.js';
import { helixPoint, splinePoint } from './splines.js';
import { add, cross, dot, length, scale, sub, unit } from '../core/vectors.js';

const TURN = 2 * Math.PI;
const SAME = 1e-7;
const ROUND = new Set(['cone', 'sphere', 'torus']);

// The angle from one direction to another, from -half a turn to half a turn.
const between = (a, b) => ((((b - a + Math.PI) % TURN) + TURN) % TURN) - Math.PI;

// `shape` with them, or those faces of it that `wants` says. Throws where one has
// no place for it.
export function withSeams(shape, wants = () => true) {
    const own = { ...shape, vertices: [...shape.vertices], edges: [...shape.edges] };
    // An edge that was cut, as the two it is now.
    const cuts = new Map();
    const uncut = (loop) => loop.flatMap((one) => {
        const halves = cuts.get(one.edge);
        if (!halves) return [one];
        const both = halves.map((edge) => ({ edge, backwards: one.backwards }));
        return uncut(one.backwards ? both.reverse() : both);
    });
    const faces = shape.shells.flatMap((shell) => shell.faces);
    const made = new Map(faces.map((face) => [face, wants(face) && ROUND.has(face.surface.kind) && Math.abs((face.surface.ratio ?? 1) - 1) < 1e-9 ? seamed(own, face, cuts, uncut) : face]));
    own.shells = shape.shells.map((shell) => ({ ...shell, faces: shell.faces.map((face) => { const now = made.get(face); return { ...now, loops: now.loops.map(uncut) }; }) }));
    return own;
}

// Loops without the seam they may have, and the edges that are only points.
function bareLoops(own, loops) {
    const isPoint = ({ edge }) => own.edges[edge].curve.kind === 'line' && own.edges[edge].a === own.edges[edge].b;
    return loops.flatMap((loop) => withoutSeam(own, loop)).filter((loop) => !loop.every(isPoint)).map((loop) => loop.filter((one) => !isPoint(one)));
}

// `shape` with each whole ball as two halves, for Rhino's writer, which can't
// tell the two sides of a ball's only edge apart.
export function withHalves(shape) {
    const own = { ...shape, vertices: [...shape.vertices], edges: [...shape.edges] };
    const halves = (face) => {
        const { surface, loops, reversed } = face;
        if (surface.kind !== 'sphere' || bareLoops(own, loops).length) return [face];
        const { centre } = surface;
        const radius = Math.abs(surface.radius);
        const corner = own.vertices.push(add(centre, [radius, 0, 0])) - 1;
        const edge = own.edges.push({ a: corner, b: corner, from: 0, to: TURN, curve: { kind: 'ellipse', centre, major: [radius, 0, 0], minor: [0, radius, 0] } }) - 1;
        const inward = reversed !== surface.radius < 0;
        return [inward, !inward].map((backwards) => ({ ...face, loops: [[{ edge, backwards }]] }));
    };
    own.shells = shape.shells.map((shell) => ({ ...shell, faces: shell.faces.flatMap(halves) }));
    return own;
}

function seamed(own, face, cuts, uncut) {
    const pointAt = ({ curve, from, to, a, b }, t) => {
        if (curve.kind === 'line') return add(own.vertices[a], scale(sub(own.vertices[b], own.vertices[a]), t));
        const u = from + (to - from) * t;
        if (curve.kind === 'ellipse') return add(curve.centre, add(scale(curve.major, Math.cos(u)), scale(curve.minor, Math.sin(u))));
        return (curve.kind === 'helix' ? helixPoint : splinePoint)(curve, u);
    };
    const loops = bareLoops(own, face.loops.map(uncut));
    let { surface } = face;
    const pointsOf = (loop) => loop.flatMap(({ edge, backwards }) => Array.from({ length: 24 }, (_, k) => pointAt(own.edges[edge], backwards ? 1 - k / 24 : k / 24)));
    if (surface.kind === 'sphere') surface = { ...surface, axis: loops.length ? unit(areaOf(pointsOf(loops[0]))) : [0, 0, 1] };
    const inward = face.reversed !== facesIn(surface);
    const round = roundOf(surface);
    // How often each loop goes round each way.
    const turns = loops.map((loop) => {
        const points = pointsOf(loop);
        return round.angles.map((angle) => {
            const list = points.map(angle);
            return Math.round(list.reduce((sum, at, k) => sum + between(at, list[(k + 1) % list.length]), 0) / TURN);
        });
    });
    const going = turns.flatMap((each, k) => (each.some(Boolean) ? [k] : []));
    const done = (list) => ({ ...face, surface, loops: list });
    const vertex = (p) => own.vertices.push(p) - 1;
    const edge = (a, b, curve, from, to) => own.edges.push({ a, b, curve, from, to }) - 1;

    if (!going.length) {
        if (loops.length || surface.kind === 'cone') return done(loops);
        // A whole ball or ring.
        if (surface.kind === 'sphere') {
            const [north, south] = [vertex(round.pole(1)), vertex(round.pole(-1))];
            const seam = edge(south, north, round.meridian(0), -Math.PI / 2, Math.PI / 2);
            return done([[{ edge: seam, backwards: false }, { edge: seam, backwards: true }]]);
        }
        const corner = vertex(pointAt({ curve: round.along(0, 0), from: 0, to: 1 }, 0));
        const [around, over] = [edge(corner, corner, round.along(0, 0), 0, TURN), edge(corner, corner, round.along(1, 0), 0, TURN)];
        return done([[{ edge: around, backwards: false }, { edge: over, backwards: false }, { edge: around, backwards: true }, { edge: over, backwards: true }]]);
    }
    if (going.length > 2 || turns.some((each) => each.reduce((sum, n) => sum + Math.abs(n), 0) > 1)) throw new Error('a face that goes round more than once');
    const way = turns[going[0]].findIndex(Boolean);
    if (going.length === 2 && (turns[going[1]][way] === 0 || turns[going[0]][way] === turns[going[1]][way])) throw new Error('a face that goes round two ways');
    const angle = round.angles[way];

    // Where the seam can be: at a corner if there is one that no hole lies by.
    const holes = loops.filter((_, k) => !going.includes(k)).map((loop) => {
        const list = pointsOf(loop).map(angle);
        let [at, least, most] = [list[0], list[0], list[0]];
        for (const next of list) { at += between(at, next); least = Math.min(least, at); most = Math.max(most, at); }
        return [(least + most) / 2, (most - least) / 2 + 0.02];
    });
    const corners = going.map((k) => loops[k].map((one) => angle(own.vertices[startOf(own, one)])));
    const clear = (at) => holes.every(([middle, half]) => Math.abs(between(middle, at)) > half);
    const candidates = [...corners.flat().filter((at) => corners.every((list) => list.some((other) => Math.abs(between(at, other)) < SAME))), ...corners.flat(), ...Array.from({ length: 90 }, (_, k) => (k * TURN) / 90 + 0.01)];
    const cornerAt = (loop, at) => loop.findIndex((one) => Math.abs(between(angle(own.vertices[startOf(own, one)]), at)) < SAME);
    const crossedAt = (loop, at) => loop.flatMap(({ edge: which }) => crossings(own.edges[which], (t) => between(at, angle(pointAt(own.edges[which], t)))).map((t) => [which, t]));
    // (A wavy loop can cross it more than once, or go back over it from a corner.)
    const once = (at) => going.every((k) => (cornerAt(loops[k], at) < 0 ? [0] : [-1e-5, 1e-5]).every((off) => crossedAt(loops[k], at + off).length === 1));
    const place = candidates.find((at) => clear(at) && once(at));
    if (place === undefined) throw new Error('a face with holes all round');

    // Those loops, each from where the seam meets it.
    const rings = going.map((k) => {
        let loop = loops[k];
        let first = cornerAt(loop, place);
        if (first < 0) {
            const [[which, t]] = crossedAt(loop, place);
            const { a, b, curve, from, to } = own.edges[which];
            const middle = vertex(pointAt(own.edges[which], t));
            if (curve.kind === 'line') throw new Error('a straight edge that goes round');
            const cut = from + (to - from) * t;
            cuts.set(which, [edge(a, middle, curve, from, cut), edge(middle, b, curve, cut, to)]);
            loop = uncut(loop);
            first = loop.findIndex((one) => startOf(own, one) === middle);
        }
        return [...loop.slice(first), ...loop.slice(0, first)];
    });
    const [a, b] = [startOf(own, rings[0][0]), rings[1] ? startOf(own, rings[1][0]) : null];
    const sense = turns[going[0]][way] * (inward ? -1 : 1);
    const seam = round.seam({ way, place, sense, a: own.vertices[a], b: b === null ? null : own.vertices[b] });
    const end = b === null ? vertex(seam.end) : b;
    const along = edge(a, end, seam.curve, seam.from, seam.to);
    return done([[...rings[0], { edge: along, backwards: false }, ...(rings[1] || []), { edge: along, backwards: true }], ...loops.filter((_, k) => !going.includes(k))]);
}

const startOf = ({ edges }, { edge, backwards }) => (backwards ? edges[edge].b : edges[edge].a);

// Whether a surface's own normal goes towards its middle.
const facesIn = (surface) => (surface.kind === 'cone' ? surface.cosine < 0 : surface.kind === 'sphere' ? surface.radius < 0 : surface.minor < 0);

function areaOf(points) {
    return points.reduce((sum, p, k) => add(sum, cross(sub(p, points[0]), sub(points[(k + 1) % points.length], points[0]))), [0, 0, 0]);
}

// Where along an edge, 0 to 1, an angle from the seam goes through 0.
function crossings(edge, off) {
    const STEPS = 48;
    const found = [];
    for (let k = 0; k < STEPS; k++) {
        let [lo, hi] = [k / STEPS, (k + 1) / STEPS];
        const [a, b] = [off(lo), off(hi)];
        if (a > 0 === b > 0 || Math.abs(a - b) > Math.PI) continue;
        for (let n = 0; n < 60; n++) { const middle = (lo + hi) / 2; if (off(middle) > 0 === a > 0) lo = middle; else hi = middle; }
        found.push((lo + hi) / 2);
    }
    return found;
}

// What goes round a surface: its angles, and the seams along it.
function roundOf(surface) {
    if (surface.kind === 'cone') {
        const { centre, axis, major, sine, cosine } = surface;
        const n = unit(axis);
        const x = unit(major);
        const y = cross(n, x);
        const angle = (p) => Math.atan2(dot(sub(p, centre), y), dot(sub(p, centre), x));
        return {
            angles: [angle],
            seam({ a, b }) {
                const end = b || (Math.abs(sine) < 1e-9 ? null : add(centre, scale(n, (-length(major) * cosine) / sine)));
                if (!end) throw new Error('a cylinder with no end');
                return { end, curve: { kind: 'line', point: a, direction: unit(sub(end, a)) }, from: 0, to: length(sub(end, a)) };
            },
        };
    }
    if (surface.kind === 'sphere') {
        const { centre, axis } = surface;
        const radius = Math.abs(surface.radius);
        const n = unit(axis);
        const x = unit(cross(Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], n));
        const y = cross(n, x);
        const angle = (p) => Math.atan2(dot(sub(p, centre), y), dot(sub(p, centre), x));
        const height = (p) => Math.asin(Math.max(-1, Math.min(1, dot(sub(p, centre), n) / radius)));
        const pole = (side) => add(centre, scale(n, side * radius));
        const meridian = (at) => ({ kind: 'ellipse', centre, major: scale(add(scale(x, Math.cos(at)), scale(y, Math.sin(at))), radius), minor: scale(n, radius) });
        return {
            angles: [angle],
            pole,
            meridian,
            seam: ({ place, sense, a, b }) => ({ end: pole(sense), curve: meridian(place), from: height(a), to: b ? height(b) : (sense * Math.PI) / 2 }),
        };
    }
    const { centre, axis, across } = surface;
    const [major, minor] = [Math.abs(surface.major), Math.abs(surface.minor)];
    const n = unit(axis);
    const x = unit(sub(across || crossways(n), scale(n, dot(across || crossways(n), n))));
    const y = cross(n, x);
    const out = (at) => add(scale(x, Math.cos(at)), scale(y, Math.sin(at)));
    const around = (p) => Math.atan2(dot(sub(p, centre), y), dot(sub(p, centre), x));
    const over = (p) => { const q = sub(p, centre); return Math.atan2(dot(q, n), dot(q, out(around(p))) - major); };
    // The circle that goes one way, at an angle of the other.
    const along = (way, at) => (way
        ? { kind: 'ellipse', centre: add(centre, scale(out(at), major)), major: scale(out(at), minor), minor: scale(n, minor) }
        : { kind: 'ellipse', centre: add(centre, scale(n, minor * Math.sin(at))), major: scale(x, major + minor * Math.cos(at)), minor: scale(y, major + minor * Math.cos(at)) });
    return {
        angles: [around, over],
        along,
        seam({ way, place, sense, a, b }) {
            if (!b) throw new Error('a ring with one end');
            const angle = way ? around : over;
            // Into the face: to the left of a loop that goes round it.
            const side = way ? -sense : sense;
            const from = angle(a);
            const run = (((angle(b) - from) * side) % TURN + TURN) % TURN || TURN;
            return { curve: along(way ? 0 : 1, place), from, to: from + side * run };
        },
    };
}

const crossways = (n) => cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
