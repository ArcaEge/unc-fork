// What every format uses: bodies from triangles, exact parts, and the
// distance between two picks.

import { exportsOf, heap, outAt, write } from './module.js';

// The shortest distance between two picks, each
// { triangles: [[a, b, c]], segments: [[a, b]] } of [x, y, z]
// corners: { gap, pair: [p, q] }, or null with nothing to measure.
export function closestBetween(one, two) {
    const e = exportsOf();
    const numbers = [];
    for (const pick of [one, two]) {
        numbers.push(pick.triangles.length);
        for (const t of pick.triangles) for (const c of t) numbers.push(c[0], c[1], c[2]);
        numbers.push(pick.segments.length);
        for (const s of pick.segments) for (const c of s) numbers.push(c[0], c[1], c[2]);
    }
    write(numbers);
    e.closest_between();
    const v = heap();
    const out = outAt();
    if (v[out] < 0) return null;
    return { gap: v[out], pair: [[v[out + 1], v[out + 2], v[out + 3]], [v[out + 4], v[out + 5], v[out + 6]]] };
}

// A body from meshes that know their faces (bodies.rs), as OpenCascade makes
// them: each { position, normal, index, faces: [[first, last]] }, placed by a
// 3x4 matrix (or null). It has unindexed triangles with normals, where each
// face starts, and the edges between faces, chained so each edge measures as
// one curve. `edges: false` skips the edges, which is most of the work on a
// large mesh.
export function bodyFrom(meshes, matrix, { edges: withEdges = true } = {}) {
    const e = exportsOf();
    let size = 3 + (matrix ? 12 : 0);
    for (const m of meshes) size += 4 + 2 * m.faces.length + m.position.length * (m.normal ? 2 : 1) + m.index.length;
    let at = e.scratch(size) >>> 3;
    const v = heap();
    v[at++] = withEdges ? 1 : 0;
    v[at++] = matrix ? 1 : 0;
    if (matrix) for (let k = 0; k < 12; k++) v[at++] = Number(matrix[k]);
    v[at++] = meshes.length;
    for (const m of meshes) {
        v[at++] = m.normal ? 1 : 0;
        v[at++] = m.position.length;
        v[at++] = m.index.length;
        v[at++] = m.faces.length;
        for (const [first, last] of m.faces) { v[at++] = Number(first); v[at++] = Number(last); }
        v.set(m.position, at);
        at += m.position.length;
        if (m.normal) { v.set(m.normal, at); at += m.normal.length; }
        v.set(m.index, at);
        at += m.index.length;
    }
    e.body_from();
    const body = bodyOut(e);
    delete body.order;
    return body;
}

// A body from a bare triangle soup (bodies.rs): flat regions as faces, sharp
// and open sides as edges, and `order`, the soup's triangles in the body's
// order.
export function meshBody(raw) {
    const e = exportsOf();
    const at = e.scratch(raw.length) >>> 3;
    heap().set(raw, at);
    e.mesh_body(raw.length);
    return bodyOut(e);
}

// One part's triangles from its exact shape (part.rs), for a format that
// describes shapes instead of meshing them. `part` is { faces, edges }, in
// metres:
//
// - an edge is { points } or { start, end, mid, quarter, sweep, curve },
//   whose curve is { type: 'line' | 'circle' | 'ellipse' | 'bspline', ... }
// - a face is { id, loops, surface, spline, box, area, outside }: each loop a
//   list of [edge, forward]; its surface { type: 'plane' | 'cylinder' |
//   'cone' | 'sphere' | 'torus' | 'extruded', ... }; and its B-spline
//   surface, where it has one
//
// A face on a surface whose shape is given is meshed on it. One known only
// by its kind reuses `finished` (the part as it ends up, as this returns it)
// where it is still the same face, and is otherwise filled from its
// boundary. Gives { triangles, normals, faceStarts, faceIds, approximate },
// in centimetres, `approximate` counting the faces filled that way.
export function meshExactPart(part, finished) {
    const e = exportsOf();
    const n = [];
    const num = (x) => n.push(x === undefined || x === null ? NaN : Number(x));
    const v3 = (v) => { if (v) n.push(1, Number(v[0]), Number(v[1]), Number(v[2])); else n.push(0); };
    const list = (a) => { a = a || []; n.push(a.length); for (const x of a) n.push(Number(x)); };
    const curveSpline = (c) => { num(c.degree); list(c.knots); list(c.controlPoints); n.push(c.rational ? 1 : 0, c.periodic ? 1 : 0); };
    const edges = part.edges || [];
    n.push(edges.length);
    for (const edge of edges) {
        if (edge.points) {
            n.push(1, edge.points.length);
            for (const p of edge.points) n.push(Number(p[0]), Number(p[1]), Number(p[2]));
            continue;
        }
        n.push(0);
        v3(edge.start); v3(edge.end); v3(edge.mid); v3(edge.quarter);
        num(edge.sweep);
        const c = edge.curve || {};
        if (c.type === 'circle') { n.push(1); v3(c.origin); v3(c.normal); num(c.radius); }
        else if (c.type === 'ellipse') { n.push(2); v3(c.origin); v3(c.normal); v3(c.majorAxis); num(c.majorRadius); num(c.minorRadius); }
        else if (c.type === 'bspline') { if (c.controlPoints) { n.push(3, 1); curveSpline(c); } else n.push(3, 0); }
        else if (c.type === 'line') n.push(4);
        else n.push(0);
    }
    const faces = part.faces || [];
    const finishedAt = new Map();
    if (finished?.triangles && finished.faceIds) finished.faceIds.forEach((id, k) => finishedAt.set(id, k));
    n.push(faces.length);
    for (const face of faces) {
        const loops = face.loops || [];
        n.push(loops.length);
        for (const loop of loops) {
            n.push(loop.length);
            for (const [at, forward] of loop) n.push(Number(at), forward ? 1 : 0);
        }
        const d = face.surface;
        if (!d) n.push(0);
        else if (d.type === 'plane') { n.push(1); v3(d.origin); v3(d.normal); }
        else if (d.type === 'cylinder') { n.push(2); v3(d.origin); v3(d.axis); num(d.radius); }
        else if (d.type === 'cone') { n.push(3); v3(d.origin); v3(d.axis); num(d.radius); num(d.halfAngle); }
        else if (d.type === 'sphere') { n.push(4); v3(d.origin); num(d.radius); }
        else if (d.type === 'torus') { n.push(5); v3(d.origin); v3(d.axis); num(d.majorRadius); num(d.minorRadius); }
        else if (d.type === 'extruded') {
            n.push(6);
            if (d.profile && d.profile.type === 'bspline') { n.push(1); curveSpline(d.profile); } else n.push(0);
            v3(d.direction);
        } else n.push(7);
        const s = face.spline;
        if (s) {
            n.push(1); num(s.du); num(s.dv); num(s.nu); num(s.nv); n.push(s.rational ? 1 : 0);
            list(s.uKnots); list(s.vKnots);
            const [pu, pv] = s.periodic || [false, false];
            n.push(pu ? 1 : 0, pv ? 1 : 0);
            list(s.points);
        } else n.push(0);
        if (face.box) { n.push(1); for (let k = 0; k < 6; k++) num(face.box[k]); } else n.push(0);
        num(face.area);
        num(face.outside);
        n.push(finishedAt.has(face.id) ? finishedAt.get(face.id) : -1);
    }
    if (finishedAt.size) {
        n.push(1);
        list(finished.triangles);
        if (finished.normals) { n.push(1); list(finished.normals); } else n.push(0);
        list(finished.faceStarts);
    } else n.push(0);
    write(n);
    e.mesh_part();
    const buffer = e.memory.buffer;
    const r = new Float64Array(buffer, e.result(), e.result_len());
    const [triangles, normals, starts, count] = r;
    const ids = Array.from(r.subarray(4, 4 + count), (k) => faces[k].id);
    const floats = e.floats();
    return {
        triangles: new Float32Array(buffer, floats, triangles).slice(),
        normals: new Float32Array(buffer, floats + 4 * triangles, normals).slice(),
        faceStarts: new Uint32Array(buffer, e.wholes(), starts).slice(),
        faceIds: ids,
        approximate: r[4 + count],
    };
}

// body_from's and mesh_body's results: the counts, the face and edge
// starts in `result`, the triangles, normals and edges in `floats` and the
// triangles' order in `wholes`.
function bodyOut(e) {
    const buffer = e.memory.buffer;
    const r = new Float64Array(buffer, e.result(), e.result_len());
    const [triangles, hasNormals, faceStarts, hasEdges, edges, edgeStarts, order] = r.subarray(0, 7);
    const floatsAt = e.floats();
    let f = 0;
    const floats = (n) => { const out = new Float32Array(buffer, floatsAt + 4 * f, n).slice(); f += n; return out; };
    const body = {
        triangles: floats(triangles),
        normals: hasNormals ? floats(triangles) : null,
        faceStarts: Array.from(r.subarray(7, 7 + faceStarts)),
        edges: hasEdges ? floats(edges) : null,
        edgeStarts: Array.from(r.subarray(7 + faceStarts, 7 + faceStarts + edgeStarts)),
        order: new Uint32Array(buffer, e.wholes(), order).slice(),
    };
    return body;
}

const KINDS = [null, 'plane', 'cylinder', 'cone', 'sphere', 'torus'];
const NONE = [0, 0, 0];

// What a face is, as the nine numbers that clearance.rs reads: a kind, a point,
// an axis or normal, and a radius or two. `m` moves it.
function putSurface(v, at, s, m = null) {
    const kind = Math.max(KINDS.indexOf(s?.kind), 0);
    const p = (kind && s.point) || NONE;
    const n = (kind && (s.normal || s.axis)) || NONE;
    // (A size is only the same after a move that keeps sizes; one that doesn't
    // fails the check that its corners are on it.)
    v[at] = kind;
    for (let k = 0; k < 3; k++) {
        v[at + 1 + k] = m ? m[k] * p[0] + m[4 + k] * p[1] + m[8 + k] * p[2] + m[12 + k] : p[k];
        v[at + 4 + k] = m ? m[k] * n[0] + m[4 + k] * n[1] + m[8 + k] * n[2] : n[k];
    }
    v[at + 7] = kind === 3 ? s.angle : kind === 5 ? s.major : s?.radius ?? 0;
    v[at + 8] = kind === 5 ? s.minor : 0;
}
function surfaceAt(n, at) {
    const kind = KINDS[n[at]];
    return {
        kind, point: Array.from(n.slice(at + 1, at + 4)), axis: Array.from(n.slice(at + 4, at + 7)),
        ...(kind === 'torus' ? { major: n[at + 7], minor: n[at + 8] } : kind === 'cone' ? { angle: n[at + 7] } : { radius: n[at + 7] }),
    };
}

// Takes in a part whose gaps are to be measured (clearance.rs): a list of
// bodies: { triangles, matrix (4x4, by columns, or null), faceStarts,
// faceSurfaces }. `drop()` lets it go, which has to be done.
export function clearancePart(bodies) {
    const e = exportsOf();
    const startsOf = ({ faceStarts }) => (faceStarts?.length ? faceStarts : [0]);
    let size = 1;
    for (const body of bodies) size += 2 + Math.floor(body.triangles.length / 9) * 9 + startsOf(body).length * 10;
    let at = e.scratch(size) >>> 3;
    const v = heap();
    v[at++] = bodies.length;
    for (const { triangles, matrix: m, faceStarts, faceSurfaces } of bodies) {
        const count = Math.floor(triangles.length / 9) * 9;
        const starts = startsOf({ faceStarts });
        v[at++] = count / 9;
        v[at++] = starts.length;
        if (m) {
            for (let k = 0; k < count; k += 3) {
                const [x, y, z] = [triangles[k], triangles[k + 1], triangles[k + 2]];
                v[at++] = m[0] * x + m[4] * y + m[8] * z + m[12];
                v[at++] = m[1] * x + m[5] * y + m[9] * z + m[13];
                v[at++] = m[2] * x + m[6] * y + m[10] * z + m[14];
            }
        } else {
            v.set(count === triangles.length ? triangles : triangles.subarray(0, count), at);
            at += count;
        }
        v.set(starts, at);
        at += starts.length;
        for (let f = 0; f < starts.length; f++) {
            putSurface(v, at, faceSurfaces?.[f], m);
            at += 9;
        }
    }
    const id = e.clearance_part();
    return { id, drop: () => e.clearance_drop(id) };
}

// How two of those sit against each other: null where they don't come within
// `reach`. Gives { nearer, faces, looks, close }:
//
// - `nearer`: the closest the two come, as closestBetween gives it, where that
//   is nearer than any look, else null
// - `faces`: each part's faces as [{ kind, point, axis, radius, major, minor,
//   hole }], kind null where it isn't known
// - `looks`: every place where they face each other, ten numbers each: the gap
//   (less than 0 where they overlap), the place, the way out there, the two
//   faces and which part it is on
// - `close`: for each part { points, gaps }, the triangles of it that are
//   within `within` of the other, and the gap at each corner, cut up as finely
//   as `detail` (1 for the finest), and only as `steps` need it where any are
//   given: the gaps where what is drawn changes
export function clearanceOf(one, two, { within, detail, reach, steps }) {
    const e = exportsOf();
    write(steps);
    if (!e.clearance(one.id, two.id, within, detail, reach, steps.length)) return null;
    const r = new Float64Array(e.memory.buffer, e.result(), e.result_len());
    let k = 0;
    const next = (n) => Array.from(r.subarray(k, (k += n)));
    const [gap, ...ends] = next(7);
    const faces = [0, 1].map(() => Array.from({ length: next(1)[0] }, () => {
        const n = next(10);
        return { ...surfaceAt(n, 0), hole: n[9] < 0 };
    }));
    const looks = Float64Array.from(r.subarray(k + 1, (k += 1 + r[k] * 10)));
    let from = e.floats() >>> 2;
    const close = next(2).map((count) => {
        const f = new Float32Array(e.memory.buffer, from * 4, count * 12);
        from += count * 12;
        const points = new Float32Array(count * 9);
        const gaps = new Float32Array(count * 3);
        for (let corner = 0; corner < count * 3; corner++) {
            points.set(f.subarray(corner * 4, corner * 4 + 3), corner * 3);
            gaps[corner] = f[corner * 4 + 3];
        }
        return { points, gaps };
    });
    return { nearer: gap < 0 ? null : { gap, pair: [ends.slice(0, 3), ends.slice(3)] }, faces, looks, close };
}

// A body's mesh with more triangles where it curves (round.rs), or null where
// it is round enough: `off` and `least` in centimetres, `turn` in radians, `free`
// how many times those for freeform faces, and `most` triangles at the end. Gives { triangles, normals, colors, faceStarts,
// faceSurfaces, edges, edgeStarts }, with the faces and edges in the order
// they were. `faceSurfaces` has what was found of the curved ones, for the gap
// check, which can't tell it from so many small pieces.
export function rounder({ triangles, normals, colors, faceStarts, faceSurfaces, edges, edgeStarts }, { off, turn, least, free = 1, most }) {
    const e = exportsOf();
    const [lines, runs, starts] = [edges || [], (edges && edgeStarts) || [], faceStarts || []];
    const lists = [triangles, normals, ...(colors ? [colors] : []), lines];
    const before = 10 + starts.length * 10 + runs.length;
    const singles = lists.reduce((sum, list) => sum + list.length, 0);
    const from = e.scratch(before + Math.ceil(singles / 2));
    const v = heap();
    let at = from >>> 3;
    for (const list of [[triangles.length, colors ? 1 : 0, starts.length, lines.length, runs.length, off, turn, least, free, most], starts, runs]) { v.set(list, at); at += list.length; }
    for (let f = 0; f < starts.length; f++) { putSurface(v, at, faceSurfaces?.[f]); at += 9; }
    const f = new Float32Array(e.memory.buffer, from + before * 8, singles);
    at = 0;
    for (const list of lists) { f.set(list, at); at += list.length; }
    if (!e.rounder()) return null;
    const result = new Float64Array(e.memory.buffer, e.result(), e.result_len());
    const [corners, edged] = result;
    at = e.floats();
    const floats = (n) => { const out = new Float32Array(e.memory.buffer, at, n).slice(); at += 4 * n; return out; };
    const wholes = new Uint32Array(e.memory.buffer, e.wholes(), starts.length + runs.length).slice();
    return {
        triangles: floats(corners), normals: floats(corners), colors: colors ? floats(corners) : undefined,
        edges: edges ? floats(edged) : edges,
        faceStarts: wholes.subarray(0, starts.length), edgeStarts: edgeStarts && wholes.subarray(starts.length),
        faceSurfaces: Array.from(starts, (_, k) => (result[2 + k * 9] ? surfaceAt(result, 2 + k * 9) : faceSurfaces?.[k] || null)),
    };
}
