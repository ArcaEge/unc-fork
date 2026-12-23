// B-splines for the curves and surfaces that STEP has no name for, and the
// part of a curve that an edge runs along. A spline's control points are
// [x, y, z, weight].

import { add, cross, dot, length, scale, sub, unit } from '../core/vectors.js';

const TURN = 2 * Math.PI;
const mix = (p, q, t) => p.map((v, k) => v + (q[k] - v) * t);
const lifted = ([x, y, z, w]) => [x * w, y * w, z * w, w];
const landed = ([x, y, z, w]) => [x / w, y / w, z / w, w];

// The knot span t is in: the last one that starts at or before it.
function spanAt({ degree, knots }, t) {
    let k = degree;
    while (k < knots.length - degree - 2 && knots[k + 1] <= t) k++;
    return k;
}

export function splinePoint(spline, t) {
    const { degree, knots, points } = spline;
    const u = Math.min(knots[knots.length - degree - 1], Math.max(knots[degree], t));
    const span = spanAt(spline, u);
    const d = Array.from({ length: degree + 1 }, (_, j) => lifted(points[span - degree + j]));
    for (let r = 1; r <= degree; r++) {
        for (let j = degree; j >= r; j--) {
            const k = span - degree + j;
            d[j] = mix(d[j - 1], d[j], (u - knots[k]) / (knots[k + degree - r + 1] - knots[k] || 1));
        }
    }
    return landed(d[degree]).slice(0, 3);
}

// The curve from `from` to `to` alone, so that it starts and ends where they
// are: knots are put in there until the curve has a corner to cut at.
export function trimmed(spline, from, to) {
    const { degree } = spline;
    const lo = spline.knots[degree];
    const hi = spline.knots[spline.knots.length - degree - 1];
    const slack = (hi - lo) * 1e-9;
    if (from < lo - slack * 1e3 || to > hi + slack * 1e3) throw new Error("a run past its curve's end");
    let knots = [...spline.knots];
    let points = spline.points.map(lifted);
    const cut = (t) => {
        const near = knots.find((knot) => Math.abs(knot - t) <= slack);
        const u = near ?? t;
        let times = knots.filter((knot) => knot === u).length;
        for (; times < degree; times++) {
            const span = knots.findLastIndex((knot) => knot <= u);
            const next = [];
            for (let i = 0; i <= points.length; i++) {
                if (i <= span - degree) next.push(points[i]);
                else if (i > span - times) next.push(points[i - 1]);
                else next.push(mix(points[i - 1], points[i], (u - knots[i]) / (knots[i + degree] - knots[i])));
            }
            points = next;
            knots.splice(span + 1, 0, u);
        }
        return u;
    };
    const a = cut(Math.max(lo, from));
    const b = cut(Math.min(hi, to));
    if (!(b > a)) throw new Error('a run of no length');
    // From the last of a's knots to the first of b's, with one more at each
    // end: what a spline that stops there has.
    const first = knots.lastIndexOf(a);
    const last = knots.indexOf(b);
    const middle = knots.slice(first + 1, last);
    return {
        degree,
        knots: [...Array(degree + 1).fill(a), ...middle, ...Array(degree + 1).fill(b)],
        points: points.slice(first - degree, last).map(landed),
    };
}

// The same for a run that can go on past the end of a curve that closes, round
// to its start again.
export function around(spline, from, to) {
    const { degree, knots } = spline;
    const lo = knots[degree];
    const hi = knots[knots.length - degree - 1];
    const once = hi - lo;
    const slack = once * 1e-6;
    if (from >= lo - slack && to <= hi + slack) return trimmed(spline, Math.max(lo, from), Math.min(hi, to));
    if (length(sub(splinePoint(spline, lo), splinePoint(spline, hi))) > 1e-5 || to - from > once + slack) throw new Error("a run past its curve's end");
    const turns = Math.floor((from - lo) / once + 1e-6) * once;
    const [a, b] = [from - turns, to - turns];
    if (b <= hi + slack) return trimmed(spline, Math.max(lo, a), Math.min(hi, b));
    const first = trimmed(spline, a, hi);
    const second = trimmed(spline, lo, b - once);
    return {
        degree,
        knots: [...first.knots.slice(0, -1), ...second.knots.slice(degree + 1).map((knot) => knot + once)],
        points: [...first.points, ...second.points.slice(1)],
    };
}

// ---------- helices ----------

// The point at angle t, `away` radii further from the axis and `along` it.
export function helixPoint({ centre, major, minor, pitch, axis, taper }, t, away = 0, along = 0) {
    const spoke = add(scale(major, Math.cos(t)), scale(minor, Math.sin(t)));
    return add(centre, add(scale(spoke, 1 + (taper * t) / TURN + away), add(scale(pitch, t / TURN), scale(axis, along))));
}

// A smooth cubic with a knot about every 10 degrees, which leaves the helix by
// three millionths of its radius at most. A wave carried by points evenly along
// it comes out `less` as high, so they are put that much further out; and what
// grows as it goes lags behind by `late`, which is made up for too.
const PIECE = TURN / 36;
function helixPieces(helix, from, to, away, along) {
    const { centre, major, minor, pitch, axis, taper } = helix;
    const count = Math.max(1, Math.ceil((to - from) / PIECE - 1e-9));
    const step = (to - from) / count;
    const less = (2 + Math.cos(step)) / 3;
    const late = Math.sin(step) * step / 3 / less;
    const knots = Array.from({ length: count + 7 }, (_, k) => from + step * (k - 3));
    const points = Array.from({ length: count + 3 }, (_, k) => {
        const t = from + step * (k - 1);
        const [cos, sin] = [Math.cos(t), Math.sin(t)];
        const grown = 1 + (taper * t) / TURN + away;
        const lag = (taper * late) / TURN;
        const spoke = add(scale(major, grown * cos + lag * sin), scale(minor, grown * sin - lag * cos));
        return [...add(centre, add(scale(spoke, 1 / less), add(scale(pitch, t / TURN), scale(axis, along)))), 1];
    });
    // It starts and ends where the run does.
    return trimmed({ degree: 3, knots, points }, from, to);
}
export const helixCurve = (helix, from, to) => helixPieces(helix, from, to, 0, 0);

// The surface a straight line makes carried along a helix, as far as the
// face's boundary (`rings` of points) goes; and whether the face looks the
// other way from the surface's own normal, by which way round its boundary is.
export function helixSurface(helix, rings) {
    const { centre, major, minor, pitch, axis, taper, away, along } = helix;
    const rise = dot(pitch, axis);
    const slanted = Math.abs(away) > 1e-9;
    const placeOf = (p) => {
        const q = sub(p, centre);
        const [x, y] = [dot(q, major) / dot(major, major), dot(q, minor) / dot(minor, minor)];
        const h = dot(q, axis);
        const grown = Math.hypot(x, y) - 1;
        const angle = Math.atan2(y, x);
        const middle = slanted ? 0 : along / 2;
        const turns = slanted ? (h - (grown * along) / away) / (rise - (taper * along) / away) : (h - middle) / rise;
        const t = angle + Math.round(turns - angle / TURN) * TURN;
        return [t, slanted ? (grown - (taper * t) / TURN) / away : (h - (rise * t) / TURN) / along];
    };
    const flat = rings.map((ring) => ring.map(placeOf));
    const all = flat.flat();
    if (!all.length) throw new Error('a thread with no boundary');
    const reach = (k) => { const values = all.map((p) => p[k]); return [Math.min(...values), Math.max(...values)]; };
    const [t0, t1] = reach(0);
    const [v0, v1] = reach(1);
    const room = (v1 - v0) * 0.02 || 0.01;
    const columns = [v0 - room, v1 + room].map((v) => helixPieces(helix, t0 - 0.02, t1 + 0.02, away * v, along * v));
    const areas = flat.map((ring) => ring.reduce((sum, [t, v], k) => { const [s, w] = ring[(k + 1) % ring.length]; return sum + (t * w - s * v) / 2; }, 0));
    const area = areas.reduce((best, one) => (Math.abs(one) > Math.abs(best) ? one : best), 0);
    return {
        spline: { degrees: [3, 1], knots: [columns[0].knots, [0, 0, 1, 1]], points: columns[0].points.map((p, k) => [p, columns[1].points[k]]) },
        facing: area < 0,
    };
}

// ---------- oval cylinders and cones ----------

// The round of an ellipse as a spline: eight points and back to the first.
const ROUND = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
const CORNER = Math.SQRT1_2;

// A spline moved along a line, as far as `points` go and a little more.
export function sweptSurface({ curve, along }, points) {
    const way = unit(along);
    const [first] = curve.points;
    const own = curve.points.map((p) => dot(sub(p, first), way));
    const heights = points.map((p) => dot(sub(p, first), way));
    // (The curve itself may go up and down that way.)
    const lo = Math.min(...heights) - Math.max(...own);
    const hi = Math.max(...heights) - Math.min(...own);
    if (!(hi > lo)) throw new Error('a swept surface with no height');
    const room = (hi - lo) * 0.02;
    return {
        degrees: [curve.degree, 1],
        knots: [curve.knots, [0, 0, 1, 1]],
        points: curve.points.map((p) => [lo - room, hi + room].map((h) => [...add(p, scale(way, h)), p[3]])),
    };
}

// A torus whose tube reaches its axis: the part of it that turning the tube's
// outer side gives, or with a major radius below zero its inner side, from
// where it meets the axis to where it does again.
export function pinchedSurface({ centre, axis, major, minor, across }) {
    const n = unit(axis);
    const x = unit(across || cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    const y = cross(n, x);
    const tube = Math.abs(minor);
    const end = Math.acos(Math.max(-1, Math.min(1, -major / tube)));
    const arcs = Math.ceil(end / (Math.PI / 4));
    const half = end / arcs;
    // Out from the axis and along it, in arcs of a middle point and an end.
    const outline = Array.from({ length: arcs * 2 + 1 }, (_, k) => {
        const weight = k % 2 ? Math.cos(half) : 1;
        const angle = half * k - end;
        const out = major + (tube * Math.cos(angle)) / weight;
        return [k % 2 ? out : Math.max(0, out), (tube * Math.sin(angle)) / weight, weight];
    });
    return {
        degrees: [2, 2],
        knots: [[0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4], [0, 0, 0, ...Array.from({ length: arcs - 1 }, (_, k) => [k + 1, k + 1]).flat(), arcs, arcs, arcs]],
        points: ROUND.map(([a, b], k) => outline.map(([out, up, weight]) => [...add(centre, add(scale(n, up), scale(add(scale(x, a), scale(y, b)), out))), k % 2 ? CORNER * weight : weight])),
    };
}

// A cylinder or a cone whose section is an ellipse, from a little below the
// lowest of `points` to a little above the highest.
export function ovalSurface({ centre, axis, major, sine, cosine, ratio }, points) {
    const n = unit(axis);
    const minor = scale(cross(n, major), ratio);
    const slope = sine / cosine / length(major);
    const heights = points.map((p) => dot(sub(p, centre), n));
    let [lo, hi] = [Math.min(...heights), Math.max(...heights)];
    if (!(hi > lo)) throw new Error('an oval cone with no height');
    const room = (hi - lo) * 0.02;
    // (Not past a cone's tip.)
    if (!(Math.min(1 + slope * (lo - room), 1 + slope * (hi + room)) < 1e-3)) { lo -= room; hi += room; }
    const at = (h, [x, y]) => add(centre, add(scale(n, h), scale(add(scale(major, x), scale(minor, y)), 1 + slope * h)));
    return {
        degrees: [2, 1],
        knots: [[0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4], [0, 0, 1, 1]],
        points: ROUND.map((round, k) => [lo, hi].map((h) => [...at(h, round), k % 2 ? CORNER : 1])),
    };
}
