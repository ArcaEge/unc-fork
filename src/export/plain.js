// Makes a body's shape plain enough for formats that have fewer kinds of surface
// than STEP and are stricter about solids:
//
// - a shape for each of its solids, with only its own corners and edges
// - surfaces swept, spun or offset from others as cylinders, balls and so on
//   where that is what they are, and otherwise as splines
// - every edge between two faces and no more: where solids touch along one, it is
//   there once for each
// - with `seams: false`, no edge where a surface that closes comes back to its
//   start, which only some programs put there

import { offsetSurface, pinchedSurface, roundSpline, spunSurface, sweptSurface } from './splines.js';
import { add, cross, dot, length, scale, sub, unit } from '../core/vectors.js';

export function plainShapes(shape, { seams, near }) {
    if (shape.edges.some((edge) => !edge.curve) || shape.shells.some((shell) => shell.faces.some((face) => !face.surface))) throw new Error('part of its shape is unknown');
    const lumps = new Map();
    for (const shell of shape.shells) {
        if (!lumps.has(shell.lump)) lumps.set(shell.lump, []);
        lumps.get(shell.lump).push(shell);
    }
    return [...lumps.values()].map((shells) => {
        const own = { vertices: [], edges: [], shells: [], ...(shape.loose ? { loose: shape.loose } : {}) };
        const corners = new Map();
        const cornerAt = (k) => { if (!corners.has(k)) corners.set(k, own.vertices.push(shape.vertices[k]) - 1); return corners.get(k); };
        // An edge's copies, each with which ways round it has been taken.
        const copies = new Map();
        const edgeAt = (k, backwards) => {
            if (!copies.has(k)) copies.set(k, []);
            const list = copies.get(k);
            let copy = list.find((one) => !one.taken.includes(backwards)) || null;
            if (!copy) {
                const { a, b, ...edge } = shape.edges[k];
                copy = { at: own.edges.push({ ...edge, a: cornerAt(a), b: cornerAt(b) }) - 1, taken: [] };
                list.push(copy);
            }
            copy.taken.push(backwards);
            return { edge: copy.at, backwards };
        };
        for (const { faces } of shells) {
            own.shells.push({
                lump: 0,
                faces: faces.map((face) => {
                    const loops = seams ? face.loops : face.loops.flatMap((loop) => withoutSeam(shape, loop));
                    const points = () => face.loops.flatMap((loop) => loop.flatMap(({ edge }) => along(shape, shape.edges[edge])));
                    return { reversed: face.reversed, surface: plainSurface(face.surface, points, near), loops: loops.map((loop) => loop.map(({ edge, backwards }) => edgeAt(edge, backwards))) };
                }),
            });
        }
        return own;
    });
}

// A loop less the edges it takes there and back, as the loops that leaves.
export function withoutSeam({ edges }, loop) {
    const real = loop.filter(({ edge }) => edges[edge].curve.kind !== 'line' || edges[edge].a !== edges[edge].b);
    const twice = new Set(real.filter(({ edge, backwards }) => real.some((other) => other.edge === edge && other.backwards !== backwards)).map(({ edge }) => edge));
    if (!twice.size) return [loop];
    const left = real.filter(({ edge }) => !twice.has(edge));
    const start = ({ edge, backwards }) => (backwards ? edges[edge].b : edges[edge].a);
    const end = ({ edge, backwards }) => (backwards ? edges[edge].a : edges[edge].b);
    const loops = [];
    while (left.length) {
        const own = [left.shift()];
        while (end(own[own.length - 1]) !== start(own[0])) {
            const next = left.findIndex((one) => start(one) === end(own[own.length - 1]));
            // One that doesn't close without its seam keeps it.
            if (next < 0) return [loop];
            own.push(...left.splice(next, 1));
        }
        loops.push(own);
    }
    return loops;
}

// Some points along an edge, enough to tell how far a face goes.
function along({ vertices }, { a, b, curve, from, to }) {
    const ends = [vertices[a], vertices[b]];
    if (curve.kind === 'ellipse') return [...ends, ...Array.from({ length: 16 }, (_, k) => { const t = from + ((to - from) * k) / 16; return curve.centre.map((v, j) => v + curve.major[j] * Math.cos(t) + curve.minor[j] * Math.sin(t)); })];
    // (A spline is never outside of its own points.)
    return curve.kind === 'spline' ? [...ends, ...curve.points.map((p) => p.slice(0, 3))] : ends;
}

const asSpline = (curve, lo, hi) => {
    if (curve.kind === 'spline') return curve;
    if (curve.kind === 'ellipse') return roundSpline(curve);
    if (curve.kind !== 'line') throw new Error('a surface made from a curve with no name');
    const way = unit(curve.direction);
    return { kind: 'spline', degree: 1, knots: [0, 0, 1, 1], points: [lo, hi].map((t) => [...add(curve.point, scale(way, t)), 1]) };
};

// A straight line turned round an axis that it is in a plane with: a cone or a
// cylinder. Null for any other.
export function spunLine({ curve, point, axis, turned }) {
    if (curve.kind !== 'line') return null;
    const n = unit(axis);
    const way = unit(curve.direction);
    const climb = dot(way, n);
    // From where it is furthest from the axis, of two places.
    const [out] = [curve.point, add(curve.point, way)].map((p) => { const q = sub(p, point); return { p, q, x: sub(q, scale(n, dot(q, n))) }; }).sort((a, b) => length(b.x) - length(a.x));
    const radius = length(out.x);
    if (Math.abs(climb) < 1e-9 || radius < 1e-9 || Math.abs(dot(cross(n, out.x), way)) > 1e-9 * radius) return null;
    const slope = dot(way, unit(out.x)) / climb;
    const cosine = (climb < 0 !== Boolean(turned) ? -1 : 1) / Math.hypot(1, slope);
    return { kind: 'cone', centre: add(point, scale(n, dot(out.q, n))), axis: n, major: out.x, sine: slope * cosine, cosine, ratio: 1 };
}

function plainSurface(surface, points, near) {
    const { kind } = surface;
    if (kind === 'torus' && Math.abs(surface.major) <= Math.abs(surface.minor) * (1 + 1e-9)) return { kind: 'spline', ...pinchedSurface(surface), turned: surface.minor < 0 };
    if (kind === 'swept') {
        const { curve } = surface;
        const turned = Boolean(surface.turned);
        if (curve.kind === 'line') return { kind: 'plane', point: curve.point, normal: scale(cross(curve.direction, surface.along), turned ? -1 : 1) };
        return { kind: 'spline', ...sweptSurface({ curve: asSpline(curve), along: surface.along }, points()), turned };
    }
    if (kind === 'spun') {
        const { curve, point, axis } = surface;
        const cone = spunLine(surface);
        if (cone) return cone;
        const n = unit(axis);
        let [lo, hi] = [0, 0];
        if (curve.kind === 'line') {
            const way = unit(curve.direction);
            const climb = dot(way, n);
            if (Math.abs(climb) < 1e-9) return { kind: 'plane', point: curve.point, normal: scale(n, (dot(cross(cross(n, sub(curve.point, point)), way), n) < 0 ? -1 : 1) * (surface.turned ? -1 : 1)) };
            const runs = points().map((p) => dot(sub(p, curve.point), n) / climb);
            [lo, hi] = [Math.min(...runs), Math.max(...runs)];
        }
        return { kind: 'spline', ...spunSurface({ curve: asSpline(curve, lo, hi), point, axis }), turned: Boolean(surface.turned) };
    }
    if (kind !== 'offset') return surface;
    const under = plainSurface(surface.under, points, near);
    const { distance } = surface;
    if (under.kind === 'plane') return { ...under, point: add(under.point, scale(unit(under.normal), distance)) };
    if (under.kind === 'spline') return { kind: 'spline', ...offsetSurface(under, under.turned ? -distance : distance, near / 2), turned: under.turned };
    if (under.kind === 'cone' && Math.abs(under.ratio - 1) < 1e-9) {
        const radius = length(under.major);
        const wider = radius + distance / under.cosine;
        if (wider <= 0) throw new Error('an offset past its own axis');
        return { ...under, major: scale(under.major, wider / radius) };
    }
    if (under.kind === 'sphere' && (under.radius + distance) * under.radius > 0) return { ...under, radius: under.radius + distance };
    if (under.kind === 'torus' && (under.minor + distance) * under.minor > 0) return plainSurface({ ...under, minor: under.minor + distance }, points, near);
    throw new Error('an offset of a surface with no name');
}
