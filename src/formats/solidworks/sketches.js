// The curves of a file's sketches, from Contents/Config-0-ResolvedFeatures.
//
// That section is an MFC archive of the whole feature tree: objects written
// one inside another with no lengths, so it can only be walked by knowing
// every class. A sketch's own part of it can be read without that:
//
// - Every feature starts with its name, and its id is 8 bytes after the name.
//   Both are in the feature list (features.js), so where each feature begins
//   is found by looking for them, and it goes on to where the next begins.
// - Inside a sketch come its points and then its curves, as records that all
//   start with the same 64 bytes (see headAt). The number of points is 14
//   bytes before the first. A curve names its ends, and an arc its centre, by
//   the number of a point.
// - After them, among much else, is the plane that the sketch is on: the first
//   frame after the last curve (see planeIn).
//
// Nothing is drawn on trust: an arc has to be as far from its centre at both
// ends, a spline has to pass through its points, and a curve that doesn't add
// up is counted, not drawn.

import { readFeatures, readNames } from './features.js';
import { section, strings } from './sections.js';

const TO_CM = 100;
// A sketch is a few hundred records at most; one of text or a traced picture
// can have thousands.
const MOST = 100000;
const PIECES = 48;

// The sketches of an open file, as the viewer takes them, with a line on the
// step of one that isn't drawn whole. `xml` is the file's KeyWords and
// `timeline` its features. A sketch is never worth not opening the file for.
export async function addSketches(sections, xml, timeline) {
    if (!timeline.some((step) => step.sketch)) return [];
    try {
        const bytes = await section(sections, 'Contents/Config-0-ResolvedFeatures');
        const found = bytes ? readSketches(bytes, timeline, readNames(xml)) : [];
        for (const { id, missing } of found) {
            if (missing) timeline.find((step) => step.id === id).settings.push(['Not drawn', `${missing} ${missing === 1 ? 'curve' : 'curves'}`]);
        }
        return found.filter(({ lineStarts }) => lineStarts.length).map(({ name, lines, lineStarts }) => ({ name, lines, lineStarts }));
    } catch {
        return [];
    }
}

// A sketch of a part where `matrix`, a 3 by 4 from metres to centimetres,
// puts the part.
export function movedSketch({ name, lines, lineStarts }, matrix) {
    const moved = new Float32Array(lines.length);
    for (let k = 0; k < lines.length; k += 3) {
        const [x, y, z] = [lines[k] / TO_CM, lines[k + 1] / TO_CM, lines[k + 2] / TO_CM];
        for (let r = 0; r < 3; r++) moved[k + r] = matrix[r * 4] * x + matrix[r * 4 + 1] * y + matrix[r * 4 + 2] * z + matrix[r * 4 + 3];
    }
    return { name, lines: moved, lineStarts };
}

// What each sketch in `features` draws, as [{ id, name, lines, lineStarts,
// missing }], in the order of the file. `lines` are segments in centimetres in
// the file's own axes and `missing` is how many curves couldn't be read.
// `named` is everything with a name in the tree, as { id, name }.
export function readSketches(bytes, features, named) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const wanted = new Map(features.filter((feature) => feature.sketch).map((feature) => [`${feature.id} ${feature.name}`, feature]));
    if (!wanted.size) return [];
    const all = new Set(named.map(({ id, name }) => `${id} ${name}`));
    const starts = [];
    for (const { at, text } of strings(bytes)) {
        const end = at + 4 + text.length * 2;
        if (end + 12 > bytes.length) continue;
        const key = `${view.getUint32(end + 8, true)} ${text}`;
        if (all.has(key)) starts.push({ at, end, key });
    }
    const out = [];
    starts.forEach(({ end, key }, k) => {
        const feature = wanted.get(key);
        if (!feature) return;
        const sketch = readSketch(view, end, starts[k + 1]?.at ?? bytes.length);
        if (!sketch) return;
        wanted.delete(key);
        out.push({ id: feature.id, name: feature.name, ...sketch });
    });
    // A sketch that several features use is in the tree once for each, as
    // "Sketch1<2>" and so on, but its curves are only written once.
    for (const { id, name } of wanted.values()) {
        const shared = out.filter((sketch) => sketch.name === name.replace(/<\d+>$/, ''));
        if (shared.length === 1 && name !== shared[0].name) out.push({ ...shared[0], id, name });
    }
    return out;
}

const F64 = (view, at) => view.getFloat64(at, true);
const U16 = (view, at) => view.getUint16(at, true);
const U32 = (view, at) => view.getUint32(at, true);
const I32 = (view, at) => view.getInt32(at, true);
const isOne = (view, at) => U32(view, at) === 0 && U32(view, at + 4) === 0x3ff00000;
const isEmpty = (view, at, count) => { for (let k = 0; k < count; k++) if (view.getUint8(at + k)) return false; return true; };
// In metres, so anything beyond this isn't a length.
const isLength = (value) => Number.isFinite(value) && Math.abs(value) < 1e5;
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// The next record's head:
//
//   +0   ff ff, u16 0x1f or 7 (the version), a byte, i32 -1, two u16, f32 -1
//   +17  u32, u16 0, two u16 (where it belongs), u16
//   +29  u16: 0 for a point or a curve that isn't part of the profile
//   +31  f32 -1
//   +35  an object, for what is projected from outside the sketch, else u16 0
//   +37  u16 flags: 1 a helper SolidWorks doesn't show, 8 construction
//   +39  9 bytes, f64 1, and from SolidWorks 2018 (version 11000) 8 zeros
//
// An object at +35 moves all that follows.
const HEAD = 48;
function headAt(view, from, end) {
    for (let at = from; at + HEAD + 24 <= end; at++) {
        if (view.getUint8(at) !== 0xff || view.getUint8(at + 1) !== 0xff) continue;
        const version = U16(view, at + 2);
        if ((version === 0x1f || version === 7) && I32(view, at + 5) === -1
            && U32(view, at + 13) === 0xbf800000 && U32(view, at + 31) === 0xbf800000) return at;
    }
    return -1;
}

// Where a record's own data starts after its head, or -1. `fits(at)` says
// whether what is there reads as what is looked for.
function bodyOf(view, head, end, fits) {
    const last = U16(view, head + 35) ? end - 24 : Math.min(end - 24, head + 48);
    for (let at = head + 48; at <= last; at++) {
        if (!isOne(view, at)) continue;
        if (isEmpty(view, at + 8, 8) && fits(at + 16)) return at + 16;
        if (fits(at + 8)) return at + 8;
    }
    return -1;
}

// A point: u16 flags, x, y and, unless flag 0x10 says that it is flat, z.
function pointIn(view, head, end) {
    const fits = (at) => at + 26 <= end && U16(view, at) > 0 && U16(view, at) < 0x20
        && isLength(F64(view, at + 2)) && isLength(F64(view, at + 10)) && (U16(view, at) & 0x10 || isLength(F64(view, at + 18)));
    const at = bodyOf(view, head, end, fits);
    return at < 0 ? null : [F64(view, at + 2), F64(view, at + 10), U16(view, at) & 0x10 ? 0 : F64(view, at + 18)];
}

function readSketch(view, from, end) {
    let head = headAt(view, from, end);
    if (head < from + 14) return null;
    const count = U32(view, head - 14);
    if (count > MOST) return null;
    const next = () => { head = headAt(view, head + HEAD, end); };
    const following = () => { const at = headAt(view, head + HEAD, end); return at < 0 ? end : at; };
    // One that can't be read keeps its number.
    const points = [];
    while (head >= 0 && points.length < count) { points.push(pointIn(view, head, following())); next(); }
    if (points.length < count) return null;

    const curves = [];
    let missing = 0;
    let last = points.length ? 0 : from;
    for (; head >= 0; next()) {
        last = head;
        const flags = U16(view, head + 37);
        // What is projected into the sketch is an edge of something else, and
        // SolidWorks draws neither helpers nor construction as solid lines.
        if (U16(view, head + 35) || flags & 9 || isSlot(view, head)) continue;
        const curve = curveIn(view, head, following(), points);
        if (curve) curves.push(curve);
        else missing++;
    }
    const plane = planeIn(view, last || from, end);
    if (!plane) return null;
    return { ...drawn(curves, plane), missing };
}

// A slot, which is a record among the curves but only names the two lines and
// two arcs round it, each a record of its own. In place of a curve's data it
// has six references: two u16, i32 -1 and usually 4 zeros.
function isSlot(view, head) {
    return [64, 72].some((from) => [8, 12].some((size) => [0, 1, 2, 3, 4, 5].every((k) => {
        const at = head + from + k * size;
        return at + 8 <= view.byteLength && U16(view, at) && I32(view, at + 4) === -1;
    })));
}

// A curve: two u16 for the points at its ends, a u32, f64 -1, then its kind:
//
//   line      u16 0
//   arc       i32 1 (anticlockwise) or -1, u16 its centre, four i32 -2.
//             A whole circle has one point as both ends
//   ellipse   i32 1 or -1, u16 its centre, then a u16 for the point at each
//             end of its axes, in order round it
//   parabola  u32 its focus, u32 its vertex, two i32 -2
//   spline    see splineIn
//
// Given as points along it.
function curveIn(view, head, end, points) {
    const at = bodyOf(view, head, end, (body) => body + 28 <= end && U16(view, body) < points.length && U16(view, body + 2) < points.length
        && (F64(view, body + 8) === -1 || U16(view, body + 16) <= 2));
    if (at < 0) return null;
    const [a, b] = [points[U16(view, at)], points[U16(view, at + 2)]];
    if (!a || !b) return null;
    if (F64(view, at + 8) !== -1) return splineIn(view, at, end, points, a, b);
    // Flags at +39 of the head can put a direction before the kind.
    let kind = at + 16;
    if (U16(view, head + 39) === 0x210) kind += 24;
    if (kind + 16 > view.byteLength) return null;
    const sense = I32(view, kind);
    const pointAt = (k) => points[k] || null;
    if (sense === 1 || sense === -1) {
        if (I32(view, kind + 6) === -2) return arc(pointAt(U16(view, kind + 4)), a, b, sense);
        const [centre, p, q, r, s] = [4, 6, 8, 10, 12].map((k) => pointAt(U16(view, kind + k)));
        if (centre && p && q && r && s) {
            const found = ellipse(centre, p, q, r, s, a, b, sense);
            if (found) return found;
        }
    }
    if (I32(view, kind + 8) === -2 && I32(view, kind + 12) === -2) return parabola(pointAt(U32(view, kind)), pointAt(U32(view, kind + 4)), a, b);
    const spline = splineIn(view, at, end, points, a, b);
    if (spline) return spline;
    return U16(view, kind) === 0 && U16(view, head + 29) <= 2 && !isSpline(view, kind, end) ? [a, b] : null;
}

// Points round from `a` to `b`, `at(angle)` giving each and `angle(point)` the
// angle of one.
function round(at, angle, a, b, sense) {
    const from = angle(a);
    let turn = a === b ? 2 * Math.PI : (angle(b) - from) * sense;
    while (turn <= 1e-9) turn += 2 * Math.PI;
    const pieces = Math.max(2, Math.ceil(PIECES * turn / (2 * Math.PI)));
    return Array.from({ length: pieces + 1 }, (_, k) => (k === 0 ? a : k === pieces ? b : at(from + sense * turn * k / pieces)));
}

function arc(centre, a, b, sense) {
    // (One in space, in a 3D sketch, doesn't say which way it is turned.)
    if (!centre || a[2] || b[2] || centre[2]) return null;
    const radius = gap(a, centre);
    if (!(radius > 0) || Math.abs(gap(b, centre) - radius) > radius * 1e-4 + 1e-8) return null;
    return round((t) => [centre[0] + radius * Math.cos(t), centre[1] + radius * Math.sin(t), 0],
        (p) => Math.atan2(p[1] - centre[1], p[0] - centre[0]), a, b, sense);
}

// `p` and `r` are the ends of one axis, `q` and `s` of the other.
function ellipse(centre, p, q, r, s, a, b, sense) {
    if ([centre, p, q, r, s, a, b].some((point) => point[2])) return null;
    const size = Math.max(gap(p, centre), gap(q, centre));
    const same = (m, n) => Math.hypot(m[0] - n[0], m[1] - n[1]) < size * 1e-4 + 1e-8;
    const middle = (m, n) => [(m[0] + n[0]) / 2, (m[1] + n[1]) / 2];
    const [u, v] = [p, q].map((end) => [end[0] - centre[0], end[1] - centre[1]]);
    if (!(size > 0) || !same(middle(p, r), centre) || !same(middle(q, s), centre) || Math.abs(u[0] * v[0] + u[1] * v[1]) > size * size * 1e-4) return null;
    const along = (point, axis) => ((point[0] - centre[0]) * axis[0] + (point[1] - centre[1]) * axis[1]) / (axis[0] * axis[0] + axis[1] * axis[1]);
    if ([a, b].some((point) => Math.abs(Math.hypot(along(point, u), along(point, v)) - 1) > 1e-3)) return null;
    // The angle grows from p to q, which can be clockwise.
    const way = u[0] * v[1] - u[1] * v[0] > 0 ? sense : -sense;
    return round((t) => [centre[0] + u[0] * Math.cos(t) + v[0] * Math.sin(t), centre[1] + u[1] * Math.cos(t) + v[1] * Math.sin(t), 0],
        (point) => Math.atan2(along(point, v), along(point, u)), a, b, way);
}

function parabola(focus, vertex, a, b) {
    if (!focus || !vertex || [focus, vertex, a, b].some((point) => point[2])) return null;
    const reach = gap(focus, vertex);
    if (!(reach > 0)) return null;
    const axis = [(focus[0] - vertex[0]) / reach, (focus[1] - vertex[1]) / reach];
    const across = (p) => (p[1] - vertex[1]) * axis[0] - (p[0] - vertex[0]) * axis[1];
    const at = (x) => { const y = x * x / (4 * reach); return [vertex[0] + y * axis[0] - x * axis[1], vertex[1] + y * axis[1] + x * axis[0], 0]; };
    const [from, to] = [across(a), across(b)];
    const size = gap(a, b) + reach;
    if (gap(at(from), a) > size * 1e-4 || gap(at(to), b) > size * 1e-4) return null;
    return Array.from({ length: PIECES + 1 }, (_, k) => (k === 0 ? a : k === PIECES ? b : at(from + (to - from) * k / PIECES)));
}

// The points a spline was drawn through: a u16 count, then for each a u16 with
// its top bit set, the u16 number of the point, i32 -1 and u32 0.
function throughPoints(view, from, end) {
    for (let at = from; at + 26 <= Math.min(end, from + 64); at++) {
        const count = U16(view, at);
        if (count < 2 || count > 5000 || at + 2 + count * 12 > end) continue;
        const list = [];
        for (let k = 0; k < count; k++) {
            const one = at + 2 + k * 12;
            if (!(U16(view, one) & 0x8000) || I32(view, one + 4) !== -1 || U32(view, one + 8)) break;
            list.push(U16(view, one + 2));
        }
        if (list.length === count) return { list, after: at + 2 + count * 12 };
    }
    return null;
}
const isSpline = (view, kind, end) => Boolean(throughPoints(view, kind, end));

// A spline: the points it goes through, then within a couple of hundred bytes
// a u32 count and its knots, and a u32 count and its poles (x, y and z). It is
// only taken if it starts at `a`, ends at `b` and goes through all the points.
function splineIn(view, body, end, points, a, b) {
    const through = throughPoints(view, body + 16, end);
    const from = through ? through.after : body + 16;
    const targets = (through?.list || []).map((k) => points[k]);
    if (!through || targets.some((point) => !point)) return null;
    for (let at = from; at + 40 <= Math.min(end, from + 256); at++) {
        const knots = U32(view, at);
        if (knots < 4 || knots > 20000 || at + 8 + knots * 8 > end) continue;
        const poleAt = at + 4 + knots * 8;
        const poles = U32(view, poleAt);
        const degree = knots - poles - 1;
        if (degree < 1 || degree > 9 || poles <= degree || poleAt + 4 + poles * 24 > end) continue;
        const k = Array.from({ length: knots }, (_, i) => F64(view, at + 4 + i * 8));
        if (!k.every((value, i) => Number.isFinite(value) && (!i || value >= k[i - 1])) || !(k[poles] > k[degree])) continue;
        const p = Array.from({ length: poles }, (_, i) => [0, 8, 16].map((o) => F64(view, poleAt + 4 + i * 24 + o)));
        if (!p.every((pole) => pole.every(isLength))) continue;
        const pieces = Math.min(2000, (poles - degree) * 12);
        const line = Array.from({ length: pieces + 1 }, (_, i) => onSpline(k, p, degree, k[degree] + (k[poles] - k[degree]) * i / pieces));
        const size = Math.max(...targets.map((point) => gap(point, targets[0])), gap(a, b));
        const close = size * 1e-4 + 1e-8;
        const ends = (one, two) => gap(line[0], one) < close && gap(line[pieces], two) < close;
        // How far a point is from the line drawn, whose pieces are straight.
        const off = (point) => Math.min(...line.slice(1).map((to, i) => fromPiece(point, line[i], to)));
        if ((ends(a, b) || ends(b, a)) && targets.every((point) => off(point) < size * 5e-3 + 1e-8)) return line;
    }
    return null;
}

function fromPiece(point, a, b) {
    const way = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const square = way[0] * way[0] + way[1] * way[1] + way[2] * way[2];
    const t = square ? Math.max(0, Math.min(1, ((point[0] - a[0]) * way[0] + (point[1] - a[1]) * way[1] + (point[2] - a[2]) * way[2]) / square)) : 0;
    return gap(point, [a[0] + way[0] * t, a[1] + way[1] * t, a[2] + way[2] * t]);
}

function onSpline(knots, poles, degree, t) {
    let span = degree;
    while (span < poles.length - 1 && t >= knots[span + 1]) span++;
    const d = Array.from({ length: degree + 1 }, (_, j) => [...poles[j + span - degree]]);
    for (let r = 1; r <= degree; r++) {
        for (let j = degree; j >= r; j--) {
            const i = j + span - degree;
            const width = knots[i + degree - r + 1] - knots[i];
            const part = width ? (t - knots[i]) / width : 0;
            for (let c = 0; c < 3; c++) d[j][c] = (1 - part) * d[j - 1][c] + part * d[j][c];
        }
    }
    return d[degree];
}

// A frame: a byte that says whether it is turned, nine f64 by rows if it is,
// three f64 of offset and f64 1. With the turn as R and the offset as t, a
// point s of the sketch is at R (s - t).
function frameAt(view, at, end) {
    const turned = view.getUint8(at);
    const size = turned ? 105 : 33;
    if (turned > 1 || at + size > end || !isOne(view, at + size - 8)) return null;
    const read = (from, count) => Array.from({ length: count }, (_, k) => F64(view, from + k * 8));
    const turn = turned ? read(at + 1, 9) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const offset = read(at + size - 32, 3);
    if (!offset.every(isLength)) return null;
    for (let i = 0; i < 9; i += 3) {
        for (let j = i; j < 9; j += 3) {
            const dot = turn[i] * turn[j] + turn[i + 1] * turn[j + 1] + turn[i + 2] * turn[j + 2];
            if (!(Math.abs(dot - (i === j ? 1 : 0)) < 1e-6)) return null;
        }
    }
    return { turn, offset, next: at + size };
}

// The sketch's plane is a frame and then either 3 zeros, or 00 01 00, the
// frame of the face that the sketch was drawn on and one zero. Then a u32 of 2
// to 4 and four bytes that are ff but for the lowest bits.
function planeIn(view, from, end) {
    const closes = (at) => at + 8 <= end && U32(view, at) >= 2 && U32(view, at) <= 4 && U32(view, at + 4) >= 0xfffffff0;
    for (let at = from; at + 44 <= end; at++) {
        if (view.getUint8(at) > 1) continue;
        const frame = frameAt(view, at, end);
        if (!frame || frame.next + 11 > end || view.getUint8(frame.next) || view.getUint8(frame.next + 2)) continue;
        if (!view.getUint8(frame.next + 1)) {
            if (closes(frame.next + 3)) return frame;
        } else if (view.getUint8(frame.next + 1) === 1) {
            const face = frameAt(view, frame.next + 3, end);
            if (face && face.next < end && !view.getUint8(face.next) && closes(face.next + 1)) return frame;
        }
    }
    return null;
}

// The curves as segments, where the plane puts them.
function drawn(curves, { turn, offset }) {
    const lines = [];
    const lineStarts = [];
    const place = (p) => {
        const [x, y, z] = [p[0] - offset[0], p[1] - offset[1], p[2] - offset[2]];
        return [0, 3, 6].map((r) => (turn[r] * x + turn[r + 1] * y + turn[r + 2] * z) * TO_CM);
    };
    for (const curve of curves) {
        lineStarts.push(lines.length / 6);
        const placed = curve.map(place);
        for (let k = 1; k < placed.length; k++) lines.push(...placed[k - 1], ...placed[k]);
    }
    return { lines: Float32Array.from(lines), lineStarts };
}
