// The exact shape in OpenCascade's BREP text, as export/solids.js takes one
// (export/kernel-shape.js says what that is). brep-text.js reads the same
// files' edges for drawing.
//
// The tables are read by it; this puts the shapes in the last one together:
// solids of shells of faces of wires of edges of vertices, each naming the
// ones in it with a sign (which way round it is there) and a location.

import { cross, dot, length, sub } from '../../core/vectors.js';
import { readBrepTables } from './brep-text.js';
import { apply, multiply } from './matrices.js';

// `matrix` puts the file's millimetres where the body is, in centimetres.
// Null where there is nothing in it; throws where something can't be told.
export function readBrepShape(source, matrix) {
    const { locations, curves, surfaces, shapes, root } = readBrepTables(source, { surfaces: true });
    if (!root) return null;
    const vertices = [];
    const edges = [];
    const shells = [];
    // The same vertex or edge in two faces is one. Its place is part of what
    // it is, since a shape can be used again somewhere else.
    const placedAs = () => {
        const seen = new Map();
        return (index, m, make) => {
            if (!seen.has(index)) seen.set(index, []);
            const there = seen.get(index).find((one) => one.m.every((v, k) => Math.abs(v - m[k]) < 1e-6));
            if (there) return there.at;
            const at = make();
            seen.get(index).push({ m, at });
            return at;
        };
    };
    const vertexAt = placedAs();
    const edgeAt = placedAs();
    const inside = (m, location) => (location ? multiply(m, locations[location]) : m);

    const vertexOf = (index, m) => vertexAt(index, m, () => vertices.push(apply(m, shapes[index].point)) - 1);
    const edgeOf = (index, m) => edgeAt(index, m, () => {
        const { subs, curve, degenerated } = shapes[index];
        // Forward at its curve's start, backward at its end.
        const end = (sign) => { const one = subs.find((s) => s.sign === sign); return one ? vertexOf(one.index, inside(m, one.location)) : null; };
        let [a, b] = [end('+'), end('-')];
        let edge;
        if (degenerated) {
            edge = { a: a ?? b, b: a ?? b, curve: { kind: 'line' }, from: 0, to: 1 };
        } else {
            const own = curve && curves[curve.index]?.exact;
            if (!own) throw new Error("an edge's curve is unknown");
            const placed = placeCurve(own(curve.first, curve.last), inside(m, curve.location));
            if (a === null && b === null) {
                // Round a curve that closes, with no corner on it.
                const [start] = placed.ends;
                a = b = vertices.length;
                vertices.push(start);
            }
            edge = { a: a ?? b, b: b ?? a, curve: placed.curve, from: placed.from, to: placed.to };
        }
        return edges.push(edge) - 1;
    });

    const faceOf = (index, m, reversed) => {
        const { subs, surface } = shapes[index];
        const own = surface && surfaces[surface.index];
        if (!own) throw new Error("a face's surface is unknown");
        const loops = [];
        for (const wire of subs) {
            if (shapes[wire.index].type !== 'Wi' || !'+-'.includes(wire.sign)) continue;
            const within = inside(m, wire.location);
            const turned = (wire.sign === '-') !== reversed;
            const ring = [];
            for (const one of shapes[wire.index].subs) {
                if (!'+-'.includes(one.sign)) continue;
                ring.push({ edge: edgeOf(one.index, inside(within, one.location)), backwards: (one.sign === '-') !== turned });
            }
            if (turned) ring.reverse();
            if (ring.length) loops.push(joined(ring, edges));
        }
        return { reversed, surface: placeSurface(own, inside(m, surface.location)), loops };
    };

    let lump = 0;
    const shellOf = (faces, of) => { if (faces.length) shells.push({ lump: of, faces }); };
    const walk = (index, m, reversed, solid) => {
        const shape = shapes[index];
        if (shape.type === 'Fa') { shellOf([faceOf(index, m, reversed)], lump++); return; }
        if (shape.type === 'Sh') {
            shellOf(shape.subs.filter(({ sign }) => '+-'.includes(sign)).map((face) => faceOf(face.index, inside(m, face.location), (face.sign === '-') !== reversed)), solid ?? lump++);
            return;
        }
        if (!/^(So|CS|Co)$/.test(shape.type)) return;
        const own = shape.type === 'So' ? lump++ : null;
        const from = shells.length;
        for (const sub of shape.subs) if ('+-'.includes(sub.sign)) walk(sub.index, inside(m, sub.location), (sub.sign === '-') !== reversed, own);
        // The one round the others comes first.
        if (own !== null && shells.length - from > 1) shells.push(...shells.splice(from).sort((a, b) => reach(b, edges, vertices) - reach(a, edges, vertices)));
    };
    walk(root.index, inside(matrix, root.location), root.sign === '-', null);
    return shells.length ? { vertices, edges, shells } : null;
}

// How big a shell is, corner to corner.
function reach({ faces }, edges, vertices) {
    const points = faces.flatMap(({ loops }) => loops.flat().flatMap(({ edge }) => [vertices[edges[edge].a], vertices[edges[edge].b]]));
    return points.length ? length([0, 1, 2].map((k) => Math.max(...points.map((p) => p[k])) - Math.min(...points.map((p) => p[k])))) : 0;
}

// A wire's edges, end to end: a file can list them in any order. Where one can
// be followed by several, those that lead back are gone round first, so that
// none is left out.
function joined(ring, edges) {
    const start = ({ edge, backwards }) => (backwards ? edges[edge].b : edges[edge].a);
    const end = ({ edge, backwards }) => (backwards ? edges[edge].a : edges[edge].b);
    if (ring.every((one, k) => end(one) === start(ring[(k + 1) % ring.length]))) return ring;
    const from = new Map();
    for (const one of ring) { if (!from.has(start(one))) from.set(start(one), []); from.get(start(one)).push(one); }
    const out = [];
    const stack = [{ at: start(ring[0]), by: null }];
    while (stack.length) {
        const { at, by } = stack[stack.length - 1];
        const next = from.get(at)?.shift();
        if (next) stack.push({ at: end(next), by: next });
        else { stack.pop(); if (by) out.push(by); }
    }
    out.reverse();
    if (out.length !== ring.length || !out.every((one, k) => end(one) === start(out[(k + 1) % out.length]))) throw new Error("a face's outline is open");
    return out;
}

// ---------- putting curves and surfaces in place ----------

const mover = (m) => {
    const origin = apply(m, [0, 0, 0]);
    const point = (p) => apply(m, p);
    const turn = (v) => sub(apply(m, v), origin);
    return { point, turn, scale: length(turn([1, 0, 0])), spline: (points) => points.map((p) => [...point(p), p[3]]) };
};

function movedCurve(curve, move) {
    if (curve.kind === 'line') return { kind: 'line', point: move.point(curve.point), direction: move.turn(curve.direction) };
    if (curve.kind === 'ellipse') return { kind: 'ellipse', centre: move.point(curve.centre), major: move.turn(curve.major), minor: move.turn(curve.minor) };
    return { ...curve, points: move.spline(curve.points) };
}

// `one` is { curve, from, to, ends }.
function placeCurve(one, m) {
    const move = mover(m);
    return { ...one, curve: movedCurve(one.curve, move), ends: one.ends.map(move.point) };
}

function placeSurface(surface, m) {
    const move = mover(m);
    const placed = (s) => {
        // OpenCascade's own axes can be left-handed, and its surfaces then
        // face the other way.
        const { kind, frame } = s;
        if (kind === 'spline') return { ...s, points: s.points.map(move.spline) };
        if (kind === 'swept') return { kind, curve: movedCurve(s.curve, move), along: move.turn(s.along) };
        if (kind === 'spun') return { kind, curve: movedCurve(s.curve, move), point: move.point(s.point), axis: move.turn(s.axis) };
        if (kind === 'offset') return { kind, under: placed(s.under), distance: s.distance * move.scale };
        const [centre, axis, x, y] = [move.point(frame.p), move.turn(frame.n), move.turn(frame.x), move.turn(frame.y)];
        const sign = dot(cross(x, y), axis) < 0 ? -1 : 1;
        if (kind === 'plane') return { kind, point: centre, normal: cross(x, y) };
        if (kind === 'cone') return { kind, centre, axis, major: x.map((v) => v * s.radius), sine: sign * Math.sin(s.angle), cosine: sign * Math.cos(s.angle), ratio: 1, radius: s.radius * move.scale };
        if (kind === 'sphere') return { kind, centre, radius: sign * s.radius * move.scale };
        return { kind, centre, axis, major: s.major * move.scale, minor: sign * s.minor * move.scale };
    };
    return placed(surface);
}
