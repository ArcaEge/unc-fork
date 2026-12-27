// OpenCascade's BREP text: locations, curves and edges.

import { IDENTITY, apply, invert, multiply } from './matrices.js';

// A BREP text file is a set of numbered tables (locations, curves, surfaces,
// triangulations) and then the shapes, each written as its geometry lines, a
// line of seven flags and the list of its sub-shapes. Drawing edges takes the
// locations, the 3D curves, and each edge's curve, parameter range and
// placement; brep-shape.js, which exports a shape, takes the surfaces too.

class Tokens {
    constructor(text) { this.items = text.split(/\s+/).filter(Boolean); this.at = 0; }
    next() { return this.items[this.at++]; }
    num() { return Number(this.next()); }
    nums(n) { const out = []; for (let k = 0; k < n; k++) out.push(this.num()); return out; }
}

function readLocations(tokens, count) {
    const locations = [IDENTITY];
    for (let k = 1; k <= count; k++) {
        const type = tokens.num();
        if (type === 1) {
            locations.push(tokens.nums(12));
        } else {
            let m = IDENTITY;
            for (;;) {
                const index = tokens.num();
                if (!index) break;
                const power = tokens.num();
                const base = locations[index] || IDENTITY;
                const step = power < 0 ? invert(base) : base;
                for (let p = 0; p < Math.abs(power); p++) m = multiply(step, m);
            }
            locations.push(m);
        }
    }
    return locations;
}

// One 3D curve, as a function of its parameter (and its natural range for
// the closed ones), or null for a kind this reader doesn't evaluate. `exact`
// gives the run of it from one parameter to another as { curve, from, to,
// ends }, the curve as export/solids.js takes one, and `whole` all of it.
function readCurve(tokens) {
    const type = tokens.num();
    const axis = () => ({ p: tokens.nums(3), n: tokens.nums(3), x: tokens.nums(3), y: tokens.nums(3) });
    const at = (a, u, v) => [0, 1, 2].map((i) => a.p[i] + u * a.x[i] + v * a.y[i]);
    switch (type) {
    case 1: {
        const p = tokens.nums(3);
        const d = tokens.nums(3);
        return known({ kind: 'line', point: (t) => [0, 1, 2].map((i) => p[i] + t * d[i]) }, { kind: 'line', point: p, direction: d });
    }
    case 2: {
        const a = axis();
        const r = tokens.num();
        return known({ kind: 'conic', point: (t) => at(a, r * Math.cos(t), r * Math.sin(t)) }, oval(a, r, r));
    }
    case 3: {
        const a = axis();
        const [major, minor] = tokens.nums(2);
        return known({ kind: 'conic', point: (t) => at(a, major * Math.cos(t), minor * Math.sin(t)) }, oval(a, major, minor));
    }
    case 4: {
        const a = axis();
        const focal = tokens.num();
        // A run of one is a quadratic spline, and so is a hyperbola's.
        return bent({ kind: 'free', point: (t) => at(a, (t * t) / (4 * focal), t) }, (from, to) => [...at(a, (from * to) / (4 * focal), (from + to) / 2), 1]);
    }
    case 5: {
        const a = axis();
        const [major, minor] = tokens.nums(2);
        return bent({ kind: 'free', point: (t) => at(a, major * Math.cosh(t), minor * Math.sinh(t)) }, (from, to) => {
            const [middle, w] = [(from + to) / 2, Math.cosh((to - from) / 2)];
            return [...at(a, (major * Math.cosh(middle)) / w, (minor * Math.sinh(middle)) / w), w];
        });
    }
    case 6: {
        const rational = tokens.num() === 1;
        const degree = tokens.num();
        const poles = [];
        for (let k = 0; k <= degree; k++) poles.push([...tokens.nums(3), rational ? tokens.num() : 1]);
        return known({ kind: 'free', point: (t) => bezier(poles, t) }, { kind: 'spline', degree, knots: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)], points: poles });
    }
    case 7: {
        const rational = tokens.num() === 1;
        const periodic = tokens.num() === 1;
        const degree = tokens.num();
        const poleCount = tokens.num();
        const knotCount = tokens.num();
        const poles = [];
        for (let k = 0; k < poleCount; k++) poles.push([...tokens.nums(3), rational ? tokens.num() : 1]);
        const knots = [];
        const mults = [];
        for (let k = 0; k < knotCount; k++) { knots.push(tokens.num()); mults.push(tokens.num()); }
        const [flat, unrolled] = unroll(poles, knots, mults, degree, periodic);
        return known({ kind: 'free', spans: knots.length - 1, point: bspline(flat, unrolled, degree) }, { kind: 'spline', degree, knots: flat, points: unrolled });
    }
    case 8: {
        tokens.nums(2);
        return readCurve(tokens);
    }
    case 9: {
        const offset = tokens.num();
        const direction = tokens.nums(3);
        const basis = readCurve(tokens);
        if (!basis) return null;
        return { kind: 'free', spans: basis.spans, point: (t) => {
            const h = 1e-6;
            const a = basis.point(t - h);
            const b = basis.point(t + h);
            const tangent = [0, 1, 2].map((i) => b[i] - a[i]);
            const side = [
                tangent[1] * direction[2] - tangent[2] * direction[1],
                tangent[2] * direction[0] - tangent[0] * direction[2],
                tangent[0] * direction[1] - tangent[1] * direction[0],
            ];
            const length = Math.hypot(...side) || 1;
            const p = basis.point(t);
            return [0, 1, 2].map((i) => p[i] + (offset * side[i]) / length);
        } };
    }
    default:
        return null;
    }
}

// A curve with the whole of it as export/solids.js takes one.
const known = (curve, whole) => ({ ...curve, whole, exact: (from, to) => ({ curve: whole, from, to, ends: [curve.point(from), curve.point(to)] }) });
const oval = (a, r, s) => ({ kind: 'ellipse', centre: a.p, major: a.x.map((v) => v * r), minor: a.y.map((v) => v * s) });
const bent = (curve, middle) => ({ ...curve, exact: (from, to) => {
    const ends = [curve.point(from), curve.point(to)];
    return { curve: { kind: 'spline', degree: 2, knots: [from, from, from, to, to, to], points: [[...ends[0], 1], middle(from, to), [...ends[1], 1]] }, from, to, ends };
} });

// A surface, with OpenCascade's own axes, or null for a kind this doesn't know.
function readSurface(tokens) {
    const type = tokens.num();
    const frame = () => ({ p: tokens.nums(3), n: tokens.nums(3), x: tokens.nums(3), y: tokens.nums(3) });
    const whole = () => { const curve = readCurve(tokens); return curve?.whole || null; };
    switch (type) {
    case 1: return { kind: 'plane', frame: frame() };
    case 2: return { kind: 'cone', frame: frame(), radius: tokens.num(), angle: 0 };
    case 3: return { kind: 'cone', frame: frame(), radius: tokens.num(), angle: tokens.num() };
    case 4: return { kind: 'sphere', frame: frame(), radius: tokens.num() };
    case 5: return { kind: 'torus', frame: frame(), major: tokens.num(), minor: tokens.num() };
    case 6: {
        const along = tokens.nums(3);
        const curve = whole();
        return curve && { kind: 'swept', along, curve };
    }
    case 7: {
        const [point, axis] = [tokens.nums(3), tokens.nums(3)];
        const curve = whole();
        return curve && { kind: 'spun', point, axis, curve };
    }
    case 8: {
        const rational = tokens.nums(2).some(Boolean);
        const degrees = tokens.nums(2);
        const points = Array.from({ length: degrees[0] + 1 }, () => Array.from({ length: degrees[1] + 1 }, () => [...tokens.nums(3), rational ? tokens.num() : 1]));
        return { kind: 'spline', turned: false, degrees, knots: degrees.map((d) => [...Array(d + 1).fill(0), ...Array(d + 1).fill(1)]), points };
    }
    case 9: {
        const rational = tokens.nums(2).some(Boolean);
        const periodic = tokens.nums(2).map((v) => v === 1);
        const degrees = tokens.nums(2);
        const [columns, rows, us, vs] = tokens.nums(4);
        let points = Array.from({ length: columns }, () => Array.from({ length: rows }, () => [...tokens.nums(3), rational ? tokens.num() : 1]));
        const run = (count) => { const pairs = Array.from({ length: count }, () => tokens.nums(2)); return [pairs.map(([knot]) => knot), pairs.map(([, times]) => times)]; };
        const [u, v] = [run(us), run(vs)];
        const [uKnots, across] = unroll(points, ...u, degrees[0], periodic[0]);
        let vKnots;
        points = across.map((row) => { const [knots, along] = unroll(row, ...v, degrees[1], periodic[1]); vKnots = knots; return along; });
        return { kind: 'spline', turned: false, degrees, knots: [uKnots, vKnots], points };
    }
    case 10:
        tokens.nums(4);
        return readSurface(tokens);
    case 11: {
        const distance = tokens.num();
        const under = readSurface(tokens);
        return under && { kind: 'offset', distance, under };
    }
    default:
        return null;
    }
}

function bezier(poles, t) {
    const work = poles.map(([x, y, z, w]) => [x * w, y * w, z * w, w]);
    for (let level = work.length - 1; level > 0; level--) {
        for (let k = 0; k < level; k++) {
            for (let i = 0; i < 4; i++) work[k][i] = (1 - t) * work[k][i] + t * work[k + 1][i];
        }
    }
    const [x, y, z, w] = work[0];
    return [x / w, y / w, z / w];
}

// A B-spline as OpenCascade stores it: distinct knots with multiplicities.
// A periodic one is unrolled the way OpenCascade's BSplCLib does: degree + 1
// - (first multiplicity) knots carried over from each end, and the poles
// taken round again.
function unroll(poles, knots, mults, degree, periodic) {
    const flat = [];
    knots.forEach((knot, k) => { for (let m = 0; m < mults[k]; m++) flat.push(knot); });
    let unrolled = poles;
    if (periodic) {
        const period = knots[knots.length - 1] - knots[0];
        const extra = Math.max(0, degree + 1 - mults[0]);
        const inner = flat.slice(0, flat.length - mults[mults.length - 1]);
        const before = inner.slice(inner.length - extra).map((u) => u - period);
        const after = flat.slice(mults[0], mults[0] + extra).map((u) => u + period);
        flat.unshift(...before);
        flat.push(...after);
        const count = flat.length - degree - 1;
        unrolled = Array.from({ length: count }, (_, j) => poles[j % poles.length]);
    }
    return [flat, unrolled];
}

function bspline(flat, unrolled, degree) {
    const homogeneous = unrolled.map(([x, y, z, w]) => [x * w, y * w, z * w, w]);
    const last = homogeneous.length - 1;
    return (t) => {
        let span = degree;
        while (span < last && flat[span + 1] <= t) span++;
        const d = [];
        for (let j = 0; j <= degree; j++) d.push([...homogeneous[Math.min(last, Math.max(0, span - degree + j))]]);
        for (let r = 1; r <= degree; r++) {
            for (let j = degree; j >= r; j--) {
                const i = span - degree + j;
                const left = flat[i];
                const right = flat[i + degree + 1 - r];
                const alpha = right === left ? 0 : (t - left) / (right - left);
                for (let c = 0; c < 4; c++) d[j][c] = (1 - alpha) * d[j - 1][c] + alpha * d[j][c];
            }
        }
        const [x, y, z, w] = d[degree];
        return [x / w, y / w, z / w];
    };
}

// The section headers, so the tables this reader doesn't need (2D curves,
// polygons, surfaces, triangulations) can be stepped over whole.
const SECTIONS = ['Locations', 'Curve2ds', 'Curves', 'Polygon3D', 'PolygonOnTriangulations', 'Surfaces', 'Triangulations', 'TShapes'];

// A BREP text's tables: the locations, the curves and (if asked for) the
// surfaces, each from 1 as the file counts them; the shapes, each { type, subs }
// with what it takes besides (an edge's curve, a face's surface, a vertex's
// point); and which of them is the whole. Binary BREP isn't read.
export function readBrepTables(source, { surfaces: withSurfaces = false } = {}) {
    const lines = source.split(/\r?\n/);
    const starts = {};
    lines.forEach((line, k) => {
        const match = line.match(/^(\w+) (\d+)\s*$/);
        if (match && SECTIONS.includes(match[1]) && !(match[1] in starts)) starts[match[1]] = { line: k, count: Number(match[2]) };
    });
    if (!starts.TShapes) throw new Error('not a BREP text file');
    const block = (name) => {
        const start = starts[name];
        if (!start) return null;
        const following = SECTIONS.map((s) => starts[s]?.line).filter((l) => l > start.line);
        const end = following.length ? Math.min(...following) : lines.length;
        return new Tokens(lines.slice(start.line + 1, end).join(' '));
    };

    const locations = starts.Locations ? readLocations(block('Locations'), starts.Locations.count) : [IDENTITY];
    const table = (name, read) => {
        const list = [null];
        if (!starts[name]) return list;
        const tokens = block(name);
        for (let k = 0; k < starts[name].count; k++) {
            const before = tokens.at;
            const one = read(tokens);
            list.push(one);
            // An unknown kind leaves the rest unreadable.
            if (!one && tokens.at === before + 1) break;
        }
        return list;
    };
    const curves = table('Curves', readCurve);
    const surfaces = withSurfaces ? table('Surfaces', readSurface) : [];

    // The shapes, written last first: the k-th written is number count - k.
    const count = starts.TShapes.count;
    const shapes = new Array(count + 1);
    let k = starts.TShapes.line + 1;
    for (let written = 0; written < count && k < lines.length; written++) {
        while (k < lines.length && !lines[k].trim()) k++;
        const type = lines[k++].trim();
        const geometry = [];
        while (k < lines.length && !/^\s*[01]{7}\s*$/.test(lines[k])) geometry.push(lines[k++]);
        k++;
        const subs = [];
        for (let done = false; k < lines.length && !done; k++) {
            const parts = lines[k].trim().split(/\s+/).filter(Boolean);
            for (let p = 0; p < parts.length; p++) {
                if (parts[p] === '*') { done = true; break; }
                subs.push({ sign: parts[p][0], index: Number(parts[p].slice(1)), location: Number(parts[++p]) });
            }
        }
        // Numbered from the end, as the shapes are.
        const shape = { type, subs };
        const numbers = (line) => (line || '').trim().split(/\s+/).map(Number);
        if (type === 'Ve') shape.point = numbers(geometry[1]).slice(0, 3);
        if (type === 'Fa') { const [, , index, location] = numbers(geometry[0]); shape.surface = { index, location }; }
        if (type === 'Ed') {
            shape.degenerated = numbers(geometry[0])[3] === 1;
            for (const line of geometry.slice(1)) {
                const t = line.trim().split(/\s+/).map(Number);
                if (t[0] === 1) { shape.curve = { index: t[1], location: t[2], first: t[3], last: t[4] }; break; }
            }
        }
        shapes[count - written] = shape;
    }
    // The root shape and its location follow the table.
    let root = null;
    for (; k < lines.length; k++) {
        const match = lines[k].trim().match(/^([+\-ie]?)(\d+)\s+(\d+)/);
        if (match) { root = { sign: match[1] || '+', index: Number(match[2]), location: Number(match[3]) }; break; }
    }
    return { locations, curves, surfaces, shapes, root };
}

// Every edge in a BREP text, as a list of points along it (in millimetres,
// placed), one list per edge.
export function readBrepEdges(source) {
    const { locations, curves, shapes, root } = readBrepTables(source);
    if (!root) return [];

    const edges = [];
    const seen = new Set();
    const walk = (index, matrix, path) => {
        const shape = shapes[index];
        if (!shape) return;
        if (shape.type === 'Ed') {
            const key = `${index}@${path}`;
            if (seen.has(key) || !shape.curve) return;
            seen.add(key);
            const curve = curves[shape.curve.index];
            if (!curve) return;
            const placed = multiply(matrix, locations[shape.curve.location] || IDENTITY);
            edges.push(sample(curve, shape.curve.first, shape.curve.last).map((point) => apply(placed, point)));
            return;
        }
        for (const sub of shape.subs) {
            if (sub.sign !== '+' && sub.sign !== '-') continue;
            walk(sub.index, multiply(matrix, locations[sub.location] || IDENTITY), sub.location ? `${path}/${sub.location}` : path);
        }
    };
    walk(root.index, locations[root.location] || IDENTITY, String(root.location));
    return edges;
}

// Points along a curve: two for a line, enough for a smooth circle or arc,
// and several per span for a free-form curve.
function sample(curve, first, last) {
    let count = 1;
    if (curve.kind === 'conic') count = Math.max(8, Math.ceil((Math.abs(last - first) / (2 * Math.PI)) * 72));
    else if (curve.kind === 'free') count = Math.min(4096, Math.max(24, (curve.spans || 1) * 8));
    const along = (pieces) => Array.from({ length: pieces + 1 }, (_, s) => curve.point(first + ((last - first) * s) / pieces));
    const points = along(count);
    if (count <= 400) return points;
    // One of many spans takes only the points it bends enough to need (one
    // for each 7.5 degrees), but as many as that is: a thread's edge goes
    // round dozens of times.
    const needed = Math.min(count, Math.max(400, Math.ceil(turning(points) / (Math.PI / 24))));
    return needed < count ? along(needed) : points;
}

// The angle a run of points turns through in all.
function turning(points) {
    let turned = 0;
    let before = null;
    for (let k = 1; k < points.length; k++) {
        const way = points[k].map((x, i) => x - points[k - 1][i]);
        const size = Math.hypot(...way);
        if (!(size > 0)) continue;
        const unit = way.map((x) => x / size);
        if (before) turned += Math.acos(Math.max(-1, Math.min(1, unit.reduce((sum, x, i) => sum + x * before[i], 0))));
        before = unit;
    }
    return turned;
}
