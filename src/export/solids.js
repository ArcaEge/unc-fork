// Works a body's shape out into what cadmpeg takes: every curve and surface as
// one that it has a name for, or a spline, and every edge with where on its
// curve it starts and stops. A body whose exact shape is known has its true
// surfaces and curves; one that only has triangles is made of flat faces.
//
// Most formats have fewer kinds of surface than STEP and are stricter about
// what a solid is, so for those it is made plain first (plain.js).
//
// It comes out as numbers, in millimetres, which cadmpeg/src/solid.rs reads in
// the same order: change both together.

import { facets } from './facets.js';
import { plainShapes, spunLine } from './plain.js';
import { withHalves, withSeams } from './seams.js';
import { around, closes, helixCurve, helixPoint, helixSurface, offsetSurface, ovalSurface, pinchedSurface, splinePoint, sweptSurface } from './splines.js';
import { add, cross, dot, length, scale as scaled, sub, unit } from '../core/vectors.js';

// Lengths are in centimetres here, and in millimetres in the file.
const MM = 10;
// How closely edges and faces meet, in millimetres.
const NEAR = 0.001;
const TURN = 2 * Math.PI;
// How many decimals of a millimetre and of a direction say something. Meshes
// are only right to about seven digits, and the rest of theirs is noise.
const EXACT = [12, 12];
const MESH = [6, 7];

// A list of numbers that grows.
class Numbers {
    constructor() { this.list = new Float64Array(4096); this.count = 0; }
    add(...values) {
        for (const value of values) {
            if (!Number.isFinite(value)) throw new Error('a number is missing');
            if (this.count === this.list.length) { const more = new Float64Array(this.count * 2); more.set(this.list); this.list = more; }
            this.list[this.count++] = value;
        }
    }
    taken() { return this.list.slice(0, this.count); }
}

// The numbers of a body { shape, triangles }: `forms` has one list of them, or
// with `plain` one for each solid it is in. `flat` says that it had to be made
// of flat faces, and `refused` that it does have a shape of its own, which
// couldn't be had. With `seams` true, a surface that closes has an edge where it
// does, and with false none has; 'halves' has a whole ball in two as well. `loose` is for a writer that has to be told
// that numbers are rounded.
export function solidOf({ shape, triangles }, { plain = false, seams = null, loose = false } = {}) {
    if (shape) {
        try { return { forms: plain ? plainShapes(shape, { seams: seams !== false, near: NEAR / MM }).map((one) => exact(seams ? withSeams(seams === 'halves' ? withHalves(one) : one) : one, true, loose)) : [exact(withSeams(shape, wholeRing))], flat: false }; } catch { /* Its mesh will do. */ }
    }
    const { points, solids } = facets(triangles);
    return { forms: plain ? solids.map((one) => flat(only(points, one))) : [flat({ points, solids })], flat: true, refused: Boolean(shape) };
}

// (cadmpeg takes a ring with no edges for open.)
const wholeRing = ({ surface, loops }) => surface?.kind === 'torus' && !loops.length;

// One of the solids facets() gives, with only its own points.
function only(points, shells) {
    const place = new Map();
    const at = (k) => { if (!place.has(k)) place.set(k, place.size); return place.get(k); };
    const solids = [shells.map(({ closed, faces }) => ({ closed, faces: faces.map(({ normal, loops }) => ({ normal, loops: loops.map((loop) => loop.map(at)) })) }))];
    return { points: [...place.keys()].map((k) => points[k]), solids };
}

function writer([places, ways]) {
    const out = new Numbers();
    const short = (x, digits) => Number(x.toFixed(digits)) || 0;
    const point = (p) => out.add(short(p[0] * MM, places), short(p[1] * MM, places), short(p[2] * MM, places));
    // (Rounded, a direction may be a hair off its length, which cadmpeg minds.)
    const direction = (v) => out.add(...unit(unit(v).map((x) => short(x, ways))));
    // An axis and a direction square to it: `x`, as far as it is.
    const frame = (z, x) => {
        const n = unit(unit(z).map((v) => short(v, ways)));
        let across = x ? x.map((v, k) => v - n[k] * dot(x, n)) : [0, 0, 0];
        if (!x || !(length(across) > 1e-9 * length(x))) across = cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
        out.add(...n, ...unit(across));
    };
    const poles = (list) => { for (const p of list) { point(p); out.add(p[3]); } };
    const spline = ({ degree, knots, points }) => { out.add(3, degree, knots.length, ...knots, points.length); poles(points); };
    const round = (centre, normal, x, r, s) => { out.add(2); point(centre); frame(normal, x); out.add(r * MM, s * MM); };
    const splineSurface = ({ degrees, knots, points }) => {
        out.add(6, ...degrees, knots[0].length, ...knots[0], knots[1].length, ...knots[1], points.length, points[0].length);
        for (const column of points) poles(column);
    };
    return { out, point, direction, frame, spline, round, splineSurface };
}

const line = (w, a, b) => { w.out.add(1); w.point(a); w.direction(sub(b, a)); return [0, length(sub(b, a)) * MM]; };

// An ellipse, longer way first, and how much further round a point's angle is
// then than `ellipse`'s own.
function ellipse(w, { centre, major, minor }) {
    const [r, s] = [length(major), length(minor)];
    const normal = cross(major, minor);
    if (Math.abs(r - s) < 1e-9 * r) w.round(centre, normal, major, r, r);
    else if (r > s) w.round(centre, normal, major, r, s);
    else { w.round(centre, normal, minor, s, r); return -TURN / 4; }
    return 0;
}

// The curve an edge runs along, from its vertex at `a` to the one at `b`, where
// on it those are, and how far from it.
function curveOf(w, curve, a, b, closed, lo, hi) {
    if (curve.kind === 'line') return [...line(w, a, b), 0];
    if (curve.kind === 'ellipse') {
        const { centre, major, minor } = curve;
        const angle = (p) => { const q = sub(p, centre); return Math.atan2(dot(q, minor) / dot(minor, minor), dot(q, major) / dot(major, major)); };
        const more = ellipse(w, curve);
        const start = (((angle(a) + more) % TURN) + TURN) % TURN;
        // (One that starts and ends in nearly one place goes by what it says.)
        let run = (((angle(b) - angle(a)) % TURN) + TURN) % TURN;
        if (closed) run = TURN;
        else if (run < 1e-6 && hi - lo > 1) run += TURN;
        const missed = (p) => { const t = angle(p); return length(sub(p, add(centre, add(scaled(major, Math.cos(t)), scaled(minor, Math.sin(t)))))); };
        return [start, start + run, Math.max(missed(a), missed(b))];
    }
    const spline = curve.kind === 'helix' ? helixCurve(curve, lo, hi) : around(curve, lo, hi);
    // Its ends are where the edge's are, or it was misread.
    const { points, knots } = spline;
    const missed = Math.max(...[[points[0], a], [points[points.length - 1], b]].map(([p, q]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])));
    if (missed > 0.02) throw new Error("an edge's curve misses its ends");
    w.spline(spline);
    return [knots[0], knots[knots.length - 1], missed];
}

// All of a curve, which a surface is made from.
function wholeCurve(w, curve) {
    if (curve.kind === 'line') { w.out.add(1); w.point(curve.point); w.direction(curve.direction); } else if (curve.kind === 'ellipse') ellipse(w, curve);
    else if (curve.kind === 'spline') w.spline(curve);
    else throw new Error('a surface made from a curve with no name');
}

// A surface, and whether its normal is the other way from the one the file it
// comes from gives it.
function surfaceOf(w, surface, rings, reversed, fits) {
    const { kind } = surface;
    const { out } = w;
    if (kind === 'plane') { out.add(1); w.point(surface.point); w.frame(surface.normal); return false; }
    if (kind === 'cone') {
        const { centre, axis, major, sine, cosine, ratio } = surface;
        const inside = cosine < 0;
        if (Math.abs(ratio - 1) > 1e-9) { w.splineSurface(ovalSurface(surface, rings().flat())); return inside; }
        const slope = sine / cosine;
        const straight = Math.abs(slope) < 1e-12;
        out.add(straight ? 2 : 3);
        w.point(centre);
        w.frame(slope < 0 && !straight ? scaled(axis, -1) : axis, major);
        out.add(length(major) * MM);
        if (!straight) out.add(Math.atan(Math.abs(slope)));
        return inside;
    }
    if (kind === 'sphere') {
        out.add(4);
        w.point(surface.centre);
        w.frame(surface.axis || ballAxis(surface, rings(), reversed), [1, 0, 0]);
        out.add(Math.abs(surface.radius) * MM);
        return surface.radius < 0;
    }
    if (kind === 'torus') {
        const { centre, axis, major, minor } = surface;
        // One whose tube reaches its axis crosses itself there, and is only
        // read right as the part of it that is meant.
        if (Math.abs(major) < Math.abs(minor)) { w.splineSurface(pinchedSurface(surface)); return minor < 0; }
        out.add(5);
        w.point(centre);
        w.frame(axis, surface.across);
        out.add(Math.abs(major) * MM, Math.abs(minor) * MM);
        return minor < 0;
    }
    if (kind === 'spline') { w.splineSurface(surface); return surface.turned; }
    if (kind === 'swept') {
        if (surface.curve.kind === 'spline') w.splineSurface(sweptSurface(surface, rings().flat()));
        else { out.add(7); wholeCurve(w, surface.curve); w.direction(surface.along); }
        return Boolean(surface.turned);
    }
    const cone = kind === 'spun' && spunLine(surface);
    if (cone) return surfaceOf(w, cone, rings, reversed, fits);
    if (kind === 'spun') { out.add(8); wholeCurve(w, surface.curve); w.point(surface.point); w.direction(surface.axis); return Boolean(surface.turned); }
    // Readers lose their way on an offset of a surface that comes back to its
    // start, where the face crosses that: some give up on the faces after it
    // too. It is written as what it comes to.
    if (kind === 'offset' && surface.under.kind === 'spline' && closes(surface.under)) {
        const { under } = surface;
        w.splineSurface(offsetSurface(under, under.turned ? -surface.distance : surface.distance, fits / 2));
        return under.turned;
    }
    if (kind === 'offset') {
        // (Its distance goes by which way the one under it faces.)
        out.add(9);
        const at = out.count;
        out.add(0);
        const other = surfaceOf(w, surface.under, rings, reversed, fits);
        out.list[at] = surface.distance * (other ? -1 : 1) * MM;
        return other;
    }
    // A helix's: which way it faces is told by its boundary.
    const { spline, facing } = helixSurface(surface, rings());
    w.splineSurface(spline);
    return facing ? 'against' : 'along';
}

// A body's shells, of its own surfaces and curves. Throws where one can't be told.
function exact(shape, plain = false, loose = false) {
    if (shape.edges.some((edge) => !edge.curve) || shape.shells.some((shell) => shell.faces.some((face) => !face.surface))) throw new Error('part of its shape is unknown');
    const w = writer(EXACT);
    const { out } = w;
    let near = Math.max(loose ? NEAR * 1.01 : NEAR, Number(((shape.loose || 0) * MM * 1.05).toPrecision(2)));
    out.add(near);
    // Those that the faces have: some are left over where a seam was put elsewhere.
    const edges = [...new Set(shape.shells.flatMap(({ faces }) => faces.flatMap(({ loops }) => loops.flatMap((loop) => loop.map(({ edge }) => edge)))))].sort((a, b) => a - b);
    const corners = new Map([...new Set(edges.flatMap((k) => [shape.edges[k].a, shape.edges[k].b]))].sort((a, b) => a - b).map((corner, k) => [corner, k]));
    // A whole ball or ring has no edges, only a point on it, which comes after
    // the corners.
    const lone = [];
    const bare = new Map();
    for (const shell of shape.shells) for (const face of shell.faces) if (!face.loops.length) { bare.set(face, corners.size + lone.length); lone.push(onSurface(face.surface)); }
    out.add(corners.size + lone.length);
    for (const p of [...[...corners.keys()].map((k) => shape.vertices[k]), ...lone]) w.point(p);
    // An edge that is only a point, as at a cone's tip, isn't one here.
    const place = new Map();
    for (const k of edges) if (shape.edges[k].curve.kind !== 'line' || shape.edges[k].a !== shape.edges[k].b) place.set(k, place.size);
    out.add(place.size);
    for (const k of place.keys()) {
        const { curve, a, b, from, to } = shape.edges[k];
        // An edge goes the way its curve does here.
        const [first, last] = to >= from ? [a, b] : [b, a];
        out.add(corners.get(first), corners.get(last));
        const at = out.count;
        out.add(0, 0);
        const [lo, hi, missed] = curveOf(w, curve, shape.vertices[first], shape.vertices[last], a === b, Math.min(from, to), Math.max(from, to));
        out.list[at] = lo;
        out.list[at + 1] = hi;
        if (plain) near = Math.max(near, missed * MM * 1.05);
    }
    out.list[0] = near;
    out.add(shape.shells.length);
    for (const shell of shape.shells) {
        const used = new Map();
        for (const { loops } of shell.faces) for (const loop of loops) for (const { edge } of loop) if (place.has(edge)) used.set(edge, (used.get(edge) || 0) + 1);
        out.add(shell.lump, [...used.values()].every((times) => times % 2 === 0) ? 1 : 0, shell.faces.length);
        for (const face of shell.faces) {
            const rings = () => face.loops.map((loop) => loop.flatMap(({ edge, backwards }) => walk(shape, shape.edges[edge], backwards)));
            const at = out.count;
            out.add(0);
            const other = surfaceOf(w, face.surface, rings, face.reversed, Math.max(NEAR / MM, shape.loose || 0));
            const against = other === 'against' ? true : other === 'along' ? false : face.reversed !== other;
            out.list[at] = against ? 1 : 0;
            if (bare.has(face)) { out.add(1, 0, bare.get(face)); continue; }
            out.add(face.loops.length);
            for (const loop of outerFirst(face.loops, rings)) {
                const drawn = loop.filter(({ edge }) => place.has(edge));
                // A loop of no edges is a point: the number of edges, 0, and then which.
                if (!drawn.length) { out.add(0, corners.get(shape.edges[loop[0].edge].a)); continue; }
                out.add(drawn.length);
                for (const { edge, backwards } of drawn) out.add(place.get(edge), backwards !== shape.edges[edge].to < shape.edges[edge].from ? 1 : 0);
            }
        }
    }
    return out.taken();
}

// A face's loops with the one round the others first, where Rhino wants it.
function outerFirst(loops, rings) {
    if (loops.length < 2) return loops;
    const reach = rings().map((ring) => {
        const spans = [0, 1, 2].map((axis) => ring.reduce(([lo, hi], p) => [Math.min(lo, p[axis]), Math.max(hi, p[axis])], [Infinity, -Infinity]));
        return Math.hypot(...spans.map(([lo, hi]) => hi - lo)) || 0;
    });
    const outer = reach.indexOf(Math.max(...reach));
    return [loops[outer], ...loops.filter((_, k) => k !== outer)];
}

// The same of flat faces, from facets().
function flat({ points, solids }) {
    const w = writer(MESH);
    const { out } = w;
    out.add(NEAR);
    out.add(points.length);
    for (const p of points) w.point(p);
    // An edge for each two sides that meet there, going opposite ways: where more
    // than two do, there are more of it, as not every format can have that.
    const edges = new Map();
    const ends = [];
    const key = (a, b) => (a < b ? a * points.length + b : b * points.length + a);
    const taken = (a, b) => {
        const way = a < b ? 0 : 1;
        if (!edges.has(key(a, b))) edges.set(key(a, b), []);
        const same = edges.get(key(a, b));
        let one = same.find(({ used }) => used[way] < 1);
        if (!one) { one = { place: ends.length / 2, used: [0, 0] }; same.push(one); ends.push(Math.min(a, b), Math.max(a, b)); }
        one.used[way] = 1;
        return one.place;
    };
    const eachSide = (visit) => { for (const shells of solids) for (const { faces } of shells) for (const { loops } of faces) for (const loop of loops) loop.forEach((a, k) => visit(a, loop[(k + 1) % loop.length])); };
    const places = [];
    eachSide((a, b) => places.push(taken(a, b)));
    out.add(ends.length / 2);
    for (let k = 0; k < ends.length; k += 2) {
        out.add(ends[k], ends[k + 1], 0, length(sub(points[ends[k + 1]], points[ends[k]])) * MM);
        line(w, points[ends[k]], points[ends[k + 1]]);
    }
    out.add(solids.reduce((sum, shells) => sum + shells.length, 0));
    let side = 0;
    solids.forEach((shells, lump) => {
        for (const { closed, faces } of shells) {
            out.add(lump, closed ? 1 : 0, faces.length);
            for (const { normal, loops } of faces) {
                out.add(0, 1);
                w.point(points[loops[0][0]]);
                w.frame(normal, sub(points[loops[0][1]], points[loops[0][0]]));
                out.add(loops.length);
                for (const loop of loops) {
                    out.add(loop.length);
                    loop.forEach((a, k) => { const b = loop[(k + 1) % loop.length]; out.add(places[side++], a < b ? 0 : 1); });
                }
            }
        }
    });
    return out.taken();
}

const onSurface = ({ centre, axis, major, minor, radius, kind }) => {
    if (kind === 'sphere') return [centre[0], centre[1], centre[2] - Math.abs(radius)];
    const n = unit(axis);
    const out = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    return centre.map((v, k) => v + out[k] * (Math.abs(major) + Math.abs(minor)));
};

// Which way a ball's axis goes. A reader takes a loop that doesn't go round the
// axis as the outside of a face, so a ball with only holes in it has its axis
// through one of them.
function ballAxis({ centre, radius }, rings, reversed) {
    const holes = rings.map((ring) => {
        const from = ring[0];
        let turn = [0, 0, 0];
        let middle = [0, 0, 0];
        ring.forEach((p, k) => {
            const about = cross(sub(p, from), sub(ring[(k + 1) % ring.length], from));
            turn = turn.map((v, j) => v + about[j]);
            middle = middle.map((v, j) => v + (p[j] - centre[j]) / ring.length);
        });
        const out = (reversed !== radius < 0 ? -1 : 1) * dot(turn, middle);
        // (A seam, there and back, goes round nothing.)
        return length(turn) > 1e-9 * radius * radius && out < -1e-9 * length(turn) * Math.abs(radius) ? turn : null;
    });
    return holes.length && holes.every(Boolean) ? holes[0] : [0, 0, 1];
}

// Points along an edge, all but its last, in the way a loop takes it.
function walk({ vertices }, { a, b, curve, from, to }, backwards) {
    const steps = curve.kind === 'line' ? 1 : curve.kind === 'helix' ? Math.max(4, Math.ceil(Math.abs(to - from) * 4)) : 16;
    const at = (t) => {
        if (curve.kind === 'line') return vertices[a].map((v, k) => v + (vertices[b][k] - v) * t);
        const u = from + (to - from) * t;
        if (curve.kind === 'ellipse') return curve.centre.map((v, k) => v + curve.major[k] * Math.cos(u) + curve.minor[k] * Math.sin(u));
        if (curve.kind === 'helix') return helixPoint(curve, u);
        return splinePoint(curve, u);
    };
    return Array.from({ length: steps }, (_, k) => at(backwards ? 1 - k / steps : k / steps));
}
