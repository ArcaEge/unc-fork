// The exact curves of sketches, as Fusion's scene keeps them. A straight line
// is a mesh of two points. Any other curve is written as what it is, since
// Fusion only makes points of it when it draws it. Those it last made can be
// in the file too, as a "SimpleMesh" before the curve, but often aren't.
//
// Each curve is a label, a node's id and then numbers, all doubles but for the
// counts. Its box (the lowest and the highest corner) is just before the label.
//
//   CircleArc<double>        a u32 (120), 0, 1, the radius, the centre, the
//                            normal, the angles it goes from and to, and the
//                            place it starts at
//   FEllipseArc<Precision>   the centre, two radii, their two directions, the
//                            angles it goes from and to. Angles are from the
//                            second direction towards the first
//   FNurbsCurve<Precision>   the degree and the number of points (u32), the
//                            points, the number of knots (u32), the knots, two
//                            bytes that are 1 when there are weights, the
//                            weights, a tolerance, a u32 (120), and where
//                            along its knots it goes from and to

import { readString } from './bytes.js';

const ARC = 'CircleArc<double>';
const ELLIPSE = 'FEllipseArc<Precision>';
const SPLINE = 'FNurbsCurve<Precision>';
export const CURVES = new Set([ARC, ELLIPSE, SPLINE]);

// As fine as Fusion makes them: 120 pieces to a circle.
const STEP = Math.PI / 60;
const ROUND = 2 * Math.PI + 1e-6;
const MOST_POINTS = 4096;
const MOST_DEGREE = 25;
const MOST_PIECES = 512;
const FEWEST_PIECES = 24;

const doubles = (view, at, count) => {
    if (at + count * 8 > view.byteLength) return null;
    const out = Array.from({ length: count }, (_, k) => view.getFloat64(at + k * 8, true));
    return out.every((v) => Math.abs(v) < 1e9) ? out : null;
};
const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Points along centre + x cos(t) + y sin(t).
function round(centre, x, y, from, to) {
    const sweep = to - from;
    if (!(sweep > 0) || sweep > ROUND) return null;
    const pieces = Math.max(2, Math.ceil(sweep / STEP - 1e-6));
    return Array.from({ length: pieces + 1 }, (_, k) => {
        const t = from + (sweep * k) / pieces;
        return [0, 1, 2].map((a) => centre[a] + x[a] * Math.cos(t) + y[a] * Math.sin(t));
    });
}

function arc(view, at) {
    const v = doubles(view, at + 4, 14);
    if (!v) return null;
    const centre = v.slice(3, 6);
    const start = minus(v.slice(11, 14), centre);
    return round(centre, start, cross(v.slice(6, 9), start), 0, v[10] - v[9]);
}

function ellipse(view, at) {
    const v = doubles(view, at, 13);
    if (!v) return null;
    return round(v.slice(0, 3), v.slice(8, 11).map((d) => d * v[4]), v.slice(5, 8).map((d) => d * v[3]), v[11], v[12]);
}

// The place at `t`, by de Boor's way. `points` are already times their weights,
// which come fourth.
function placeOn({ degree, knots, points }, t) {
    let span = degree;
    while (span < points.length - 1 && knots[span + 1] <= t) span++;
    const d = points.slice(span - degree, span + 1).map((p) => p.slice());
    for (let r = 1; r <= degree; r++) {
        for (let j = degree; j >= r; j--) {
            const low = knots[span - degree + j];
            const wide = knots[span + 1 + j - r] - low;
            const part = wide > 0 ? (t - low) / wide : 0;
            for (let a = 0; a < 4; a++) d[j][a] = (1 - part) * d[j - 1][a] + part * d[j][a];
        }
    }
    const [x, y, z, w] = d[degree];
    return [x / w, y / w, z / w];
}

function spline(view, at) {
    if (at + 8 > view.byteLength) return null;
    const degree = view.getUint32(at, true);
    const count = view.getUint32(at + 4, true);
    if (degree < 1 || degree > MOST_DEGREE || count <= degree || count > MOST_POINTS) return null;
    const places = doubles(view, at + 8, count * 3);
    let q = at + 8 + count * 24;
    if (!places || q + 4 > view.byteLength || view.getUint32(q, true) !== count + degree + 1) return null;
    const knots = doubles(view, q + 4, count + degree + 1);
    q += 4 + (count + degree + 1) * 8;
    if (!knots || knots.some((k, n) => n && k < knots[n - 1]) || q + 2 > view.byteLength) return null;
    const weighted = view.getUint8(q) === 1;
    const weights = weighted ? doubles(view, q + 2, count) : new Array(count).fill(1);
    if (!weights || weights.some((w) => !(w > 0))) return null;
    q += 2 + (weighted ? count * 8 : 0);
    const range = doubles(view, q + 12, 2);
    if (!range) return null;
    const from = Math.max(range[0], knots[degree]);
    const to = Math.min(range[1], knots[count]);
    if (!(to > from)) return null;

    const polygon = Array.from({ length: count }, (_, k) => places.slice(k * 3, k * 3 + 3));
    // How far its points turn in all says how finely to go along it.
    let turn = 0;
    let before = null;
    for (let k = 1; k < count; k++) {
        const way = minus(polygon[k], polygon[k - 1]);
        const long = Math.hypot(...way);
        if (!(long > 1e-9)) continue;
        const unit = way.map((v) => v / long);
        if (before) turn += Math.acos(Math.max(-1, Math.min(1, dot(before, unit))));
        before = unit;
    }
    const pieces = degree === 1 ? 1 : Math.min(MOST_PIECES, Math.max(FEWEST_PIECES, Math.ceil(turn / STEP)));
    // Each knot is one of the places, as it can have a corner there.
    const stops = [from, ...new Set(knots.filter((k) => k > from && k < to)), to];
    const each = Math.ceil(pieces / (stops.length - 1));
    const curve = { degree, knots, points: polygon.map(([x, y, z], k) => [x * weights[k], y * weights[k], z * weights[k], weights[k]]) };
    const out = [placeOn(curve, from)];
    for (let k = 1; k < stops.length; k++) {
        for (let j = 1; j <= each; j++) out.push(placeOn(curve, stops[k - 1] + ((stops[k] - stops[k - 1]) * j) / each));
    }
    return out;
}

// The points of the curve whose label is `found`, or null. `sure` is whether
// they fill the box that the file gives for it.
export function readCurve(view, { label, at, end }) {
    const id = end + 4 <= view.byteLength ? readString(view, end) : null;
    if (!id) return null;
    const points = (label === ARC ? arc : label === ELLIPSE ? ellipse : spline)(view, id.end);
    if (!points || !points.every((p) => p.every(Number.isFinite))) return null;
    const box = at >= 50 ? doubles(view, at - 50, 6) : null;
    const own = [0, 1, 2].map((a) => points.reduce(([low, high], p) => [Math.min(low, p[a]), Math.max(high, p[a])], [Infinity, -Infinity]));
    const near = 0.02 * Math.max(...own.map(([low, high]) => high - low)) + 1e-6;
    return { points, sure: Boolean(box) && own.every(([low, high], a) => Math.abs(low - box[a]) < near && Math.abs(high - box[a + 3]) < near) };
}
