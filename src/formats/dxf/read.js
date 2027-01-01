// DXF drawings: each layer's outlines.

import { design } from '../../core/bodies.js';
import { readable } from '../../core/ink.js';

// A 2D drawing (a laser-cut or CNC outline, mostly) from a DXF, text or
// binary: each layer's lines, polylines, circles, arcs, ellipses and splines,
// and the blocks inserted into it, as outlines drawn like sketches.

// $INSUNITS codes, as centimetres.
const DXF_UNITS = { 1: 2.54, 2: 30.48, 3: 160934.4, 4: 0.1, 5: 1, 6: 100, 7: 100000, 8: 2.54e-6, 9: 2.54e-3, 10: 91.44, 11: 1e-8, 12: 1e-7, 13: 1e-4, 14: 10, 15: 1000, 16: 10000, 17: 100000 };
const DXF_LIMIT = 2000000;
export function readDxfFile(buffer) {
    const bytes = new Uint8Array(buffer);
    let pairs;
    if (new TextDecoder('latin1').decode(bytes.subarray(0, 18)) === 'AutoCAD Binary DXF') {
        pairs = binaryDxfPairs(bytes);
    } else {
        // Before AutoCAD 2007 (AC1021) text is in the Windows code page.
        const version = /\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*(AC\d{4})/.exec(new TextDecoder('latin1').decode(bytes.subarray(0, 4096)))?.[1];
        const old = version && version < 'AC1021';
        const lines = new TextDecoder(old ? 'windows-1252' : 'utf-8').decode(bytes).split(/\r?\n/);
        pairs = [];
        for (let k = 0; k + 1 < lines.length; k += 2) pairs.push([Number(lines[k].trim()), lines[k + 1].trim()]);
    }
    // Header units, then the blocks and entities as lists of their pairs.
    let scale = 0.1;
    const unitsAt = pairs.findIndex(([code, value]) => code === 9 && value === '$INSUNITS');
    if (unitsAt >= 0 && DXF_UNITS[Number(pairs[unitsAt + 1]?.[1])]) scale = DXF_UNITS[Number(pairs[unitsAt + 1][1])];
    const blocks = new Map();
    const entities = [];
    const layerTable = [];
    let section = null;
    let block = null;
    let current = null;
    for (const [code, value] of pairs) {
        if (code === 0) {
            if (value === 'SECTION') { section = 'pending'; current = null; continue; }
            if (value === 'ENDSEC') { section = null; current = null; continue; }
            if (section === 'BLOCKS' && value === 'BLOCK') { block = { name: '', base: [0, 0, 0], entities: [] }; current = null; continue; }
            if (section === 'BLOCKS' && value === 'ENDBLK') { if (block) blocks.set(block.name, block); block = null; current = null; continue; }
            current = { type: value, data: [] };
            if (section === 'ENTITIES') entities.push(current);
            else if (section === 'TABLES' && value === 'LAYER') layerTable.push(current);
            else if (section === 'BLOCKS' && block) block.entities.push(current);
            continue;
        }
        if (section === 'pending' && code === 2) { section = value; continue; }
        if (section === 'BLOCKS' && block && !current) {
            if (code === 2) block.name = value;
            if (code === 10) block.base[0] = Number(value);
            if (code === 20) block.base[1] = Number(value);
            if (code === 30) block.base[2] = Number(value);
            continue;
        }
        if (current) current.data.push([code, value]);
    }
    // POLYLINE's VERTEX entities follow it until SEQEND: fold them in.
    const fold = (list) => {
        const out = [];
        for (const entity of list) {
            if (entity.type === 'VERTEX' && out.length && out[out.length - 1].type === 'POLYLINE' && !out[out.length - 1].done) {
                out[out.length - 1].vertices.push(entity);
            } else if (entity.type === 'SEQEND' && out.length && out[out.length - 1].type === 'POLYLINE') {
                out[out.length - 1].done = true;
            } else {
                if (entity.type === 'POLYLINE') entity.vertices = [];
                out.push(entity);
            }
        }
        return out;
    };
    for (const b of blocks.values()) b.entities = fold(b.entities);

    const layers = new Map();
    let count = 0;
    let shapes = 0;
    const segment = (layer, a, b) => {
        if (count >= DXF_LIMIT) return;
        if (!layers.has(layer)) layers.set(layer, { lines: [], starts: [] });
        const into = layers.get(layer);
        into.lines.push(a[0] * scale, a[1] * scale, a[2] * scale, b[0] * scale, b[1] * scale, b[2] * scale);
        count++;
    };
    const path = (layer, points, transform) => {
        if (points.length < 2) return;
        if (!layers.has(layer)) layers.set(layer, { lines: [], starts: [] });
        layers.get(layer).starts.push(layers.get(layer).lines.length / 6);
        shapes++;
        const placed = points.map(transform);
        for (let k = 0; k + 1 < placed.length; k++) segment(layer, placed[k], placed[k + 1]);
    };
    const arc = (cx, cy, cz, r, from, to) => {
        if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
        const turn = 2 * Math.PI;
        let sweep = (((to - from) % turn) + turn) % turn;
        // A whole turn (5 to 365 degrees) wraps to a rounding error, not 0.
        if (sweep < 1e-9 || turn - sweep < 1e-9) sweep = turn;
        const pieces = Math.max(2, Math.ceil(sweep / (Math.PI / 32)));
        return Array.from({ length: pieces + 1 }, (_, k) => [cx + r * Math.cos(from + (sweep * k) / pieces), cy + r * Math.sin(from + (sweep * k) / pieces), cz]);
    };
    // The points between two polyline vertices with a bulge (the tangent of
    // a quarter of the arc's angle; 0 is straight).
    const bulged = (a, b, bulge) => {
        if (!bulge) return [a, b];
        const angle = 4 * Math.atan(bulge);
        const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (!chord) return [a, b];
        // The centre sits off the chord's middle, to the left for an
        // anticlockwise (positive) bulge.
        const left = [-(b[1] - a[1]) / chord, (b[0] - a[0]) / chord];
        const off = chord / 2 / Math.tan(angle / 2);
        const c = [(a[0] + b[0]) / 2 + left[0] * off, (a[1] + b[1]) / 2 + left[1] * off];
        const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
        const from = Math.atan2(a[1] - c[1], a[0] - c[0]);
        const pieces = Math.max(2, Math.ceil(Math.abs(angle) / (Math.PI / 32)));
        return Array.from({ length: pieces + 1 }, (_, k) => (k === pieces ? b
            : [c[0] + r * Math.cos(from + (angle * k) / pieces), c[1] + r * Math.sin(from + (angle * k) / pieces), a[2]]));
    };
    const inside = new Set();
    let inserts = 0;
    let withPaper = false;
    const draw = (list, placed, depth, parentLayer) => {
        for (const entity of list) {
            let transform = placed;
            if (count >= DXF_LIMIT) return;
            const get = (code, fallback = 0) => { const pair = entity.data.find(([c]) => c === code); return pair ? Number(pair[1]) : fallback; };
            const all = (code) => entity.data.filter(([c]) => c === code).map(([, v]) => Number(v));
            // Paper space (a drawing sheet's frame and title block) isn't the part.
            if (!withPaper && get(67) === 1) continue;
            let layer = entity.data.find(([c]) => c === 8)?.[1] || '0';
            if (layer === '0' && parentLayer) layer = parentLayer;
            const z = get(30);
            // An entity drawn facing down (extrusion 0, 0, -1, as some CAM
            // exports write arcs) has its own X mirrored.
            const facing = transform;
            const down = get(230, 1) < 0;
            if (down && (['CIRCLE', 'ARC', 'LWPOLYLINE', 'INSERT', 'HATCH', 'SOLID', 'TRACE'].includes(entity.type) || (entity.type === 'POLYLINE' && !(get(70) & 8)))) {
                transform = ([x, y, w]) => facing([-x, y, -w]);
            }
            switch (entity.type) {
            case 'LINE':
                path(layer, [[get(10), get(20), z], [get(11), get(21), get(31)]], transform);
                break;
            case 'CIRCLE':
                path(layer, arc(get(10), get(20), z, get(40), 0, 2 * Math.PI), transform);
                break;
            case 'ARC':
                path(layer, arc(get(10), get(20), z, get(40), (get(50) * Math.PI) / 180, (get(51) * Math.PI) / 180), transform);
                break;
            case 'LWPOLYLINE': {
                const points = [];
                let bulge = [];
                for (const [code, value] of entity.data) {
                    if (code === 10) { points.push([Number(value), 0, get(38)]); bulge.push(0); }
                    else if (code === 20 && points.length) points[points.length - 1][1] = Number(value);
                    else if (code === 42 && points.length) bulge[bulge.length - 1] = Number(value);
                }
                const closed = get(70) & 1;
                const out = [];
                const n = points.length;
                for (let k = 0; k < (closed ? n : n - 1); k++) {
                    const piece = bulged(points[k], points[(k + 1) % n], bulge[k]);
                    out.push(...(out.length ? piece.slice(1) : piece));
                }
                path(layer, out, transform);
                break;
            }
            case 'POLYLINE': {
                // A polygon or polyface mesh (flags 16, 64) isn't an outline.
                if (get(70) & 80) break;
                const points = entity.vertices.filter((v) => !(Number(v.data.find(([c]) => c === 70)?.[1] || 0) & 128)).map((v) => {
                    const g = (code) => Number(v.data.find(([c]) => c === code)?.[1] || 0);
                    return { p: [g(10), g(20), g(30)], bulge: g(42) };
                });
                const closed = get(70) & 1;
                const out = [];
                const n = points.length;
                for (let k = 0; k < (closed ? n : n - 1); k++) {
                    const piece = bulged(points[k].p, points[(k + 1) % n].p, points[k].bulge);
                    out.push(...(out.length ? piece.slice(1) : piece));
                }
                path(layer, out, transform);
                break;
            }
            case 'ELLIPSE': {
                const c = [get(10), get(20), z];
                const major = [get(11), get(21), get(31)];
                const ratio = get(40, 1);
                const from = get(41, 0);
                const turn = 2 * Math.PI;
                const span = get(42, turn) - from;
                if (!Number.isFinite(span) || !Number.isFinite(from)) break;
                // Parameters past a whole turn come back round to one.
                let sweep = ((span % turn) + turn) % turn;
                if (sweep < 1e-9 || turn - sweep < 1e-9) sweep = turn;
                const to = from + sweep;
                // The minor axis is the normal crossed with the major one.
                const minor = down ? [major[1] * ratio, -major[0] * ratio, 0] : [-major[1] * ratio, major[0] * ratio, 0];
                const pieces = Math.max(8, Math.ceil((to - from) / (Math.PI / 32)));
                path(layer, Array.from({ length: pieces + 1 }, (_, k) => {
                    const t = from + ((to - from) * k) / pieces;
                    return [0, 1, 2].map((i) => c[i] + major[i] * Math.cos(t) + minor[i] * Math.sin(t));
                }), transform);
                break;
            }
            case 'HATCH':
                // A filled area's outlines (an engraving's fill, a section's
                // hatching): each boundary as the shapes it is made of.
                for (const loop of hatchLoops(entity.data)) path(layer, loop.map(([x, y]) => [x, y, z]), transform);
                break;
            case 'SOLID':
            case 'TRACE':
            case '3DFACE': {
                // Three or four corners; a filled 2D SOLID lists its last two
                // crosswise, so its outline goes 1, 2, 4, 3.
                const corners = [0, 1, 2, 3].map((k) => [get(10 + k, get(10 + Math.min(k, 2))), get(20 + k, get(20 + Math.min(k, 2))), get(30 + k, get(30 + Math.min(k, 2)))]);
                const order = entity.type === '3DFACE' ? [0, 1, 2, 3, 0] : [0, 1, 3, 2, 0];
                path(layer, order.map((k) => corners[k]).filter((p, k, list) => k === 0 || p.some((v, i) => v !== list[k - 1][i])), transform);
                break;
            }
            case 'SPLINE': {
                const xs = all(10); const ys = all(20); const zs = all(30);
                const fx = all(11); const fy = all(21); const fz = all(31);
                const control = xs.map((x, k) => [x, ys[k] || 0, zs[k] || 0]);
                const knots = all(40);
                const degree = get(71, 3);
                const weights = all(41);
                if (control.length > degree && knots.length === control.length + degree + 1) {
                    path(layer, nurbs(degree, knots, control, weights.length === control.length ? weights : null), transform);
                } else if (fx.length >= 2) {
                    path(layer, fx.map((x, k) => [x, fy[k] || 0, fz[k] || 0]), transform);
                } else {
                    path(layer, control, transform);
                }
                break;
            }
            case 'INSERT': {
                const name = entity.data.find(([c]) => c === 2)?.[1];
                const inner = blocks.get(name);
                // A block that holds itself, directly or not, isn't followed.
                if (!inner || depth > 8 || inside.has(name) || ++inserts > 100000) break;
                const at = [get(10), get(20), z];
                const sx = get(41, 1); const sy = get(42, 1); const sz = get(43, 1);
                const angle = (get(50) * Math.PI) / 180;
                const cos = Math.cos(angle); const sin = Math.sin(angle);
                // An array insert (MINSERT): columns and rows of copies.
                const columns = Math.max(1, Math.min(1000, get(70, 1))); const rows = Math.max(1, Math.min(1000, get(71, 1)));
                const dx = get(44); const dy = get(45);
                inside.add(name);
                for (let row = 0; row < rows; row++) {
                    for (let column = 0; column < columns; column++) {
                        const place = ([x, y, w]) => {
                            const px = (x - inner.base[0]) * sx + column * dx; const py = (y - inner.base[1]) * sy + row * dy;
                            return transform([at[0] + px * cos - py * sin, at[1] + px * sin + py * cos, at[2] + (w - inner.base[2]) * sz]);
                        };
                        draw(inner.entities, place, depth + 1, layer);
                    }
                }
                inside.delete(name);
                break;
            }
            default:
                break;
            }
        }
    };
    const top = fold(entities);
    draw(top, (p) => p, 0, null);
    // A drawing laid out on its sheet alone has nothing else to show.
    if (!count && entities.some((entity) => entity.data.some(([code, value]) => code === 67 && Number(value) === 1))) {
        withPaper = true;
        shapes = 0;
        inserts = 0;
        draw(top, (p) => p, 0, null);
    }
    if (!count) throw new Error('it has no lines this preview can draw');
    let flat = true;
    for (const l of layers.values()) for (let k = 2; k < l.lines.length && flat; k += 3) flat = Math.abs(l.lines[k]) < 1e-6;
    // Each layer in its own colour, as the drawing sets it (laser cutters
    // often go by colour: one for cutting, another for engraving).
    const colours = new Map();
    for (const entry of layerTable) {
        const get = (code) => entry.data.find(([c]) => c === code)?.[1];
        const name = get(2);
        if (name === undefined) continue;
        const exact = get(420);
        const colour = exact !== undefined ? Number(exact) & 0xffffff : aciColour(Math.abs(Number(get(62))));
        if (colour !== null && Number.isFinite(colour)) colours.set(name, readable(colour));
    }
    const sketches = [...layers].filter(([, l]) => l.lines.length).map(([name, l]) => ({
        name, lines: Float32Array.from(l.lines), lineStarts: l.starts,
        ...(colours.has(name) ? { color: colours.get(name) } : {}),
    }));
    return {
        ...design([]),
        components: [{ name: null, bodies: [], hidden: [], sketches }],
        sketchFolder: 'Layers',
        summary: `${shapes} shape${shapes === 1 ? '' : 's'} on ${sketches.length} layer${sketches.length === 1 ? '' : 's'}${count >= DXF_LIMIT ? ' (first part)' : ''}`,
        details: [],
        flat,
    };
}

// A binary DXF as the same code and value pairs a text one holds: after
// its 22-byte sentinel, each group code (one byte before R13, 255 meaning
// a two-byte code follows; two bytes from R13 on) and a value whose type
// the code's range sets.
function binaryDxfPairs(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 22;
    // R12 and earlier write "0" as one byte, so "SECTION" starts a byte on.
    const wide = bytes[23] === 0;
    let utf8 = false;
    const latin = new TextDecoder('windows-1252');
    const unicode = new TextDecoder('utf-8');
    const pairs = [];
    const need = (n) => { if (at + n > bytes.length) throw new Error('it is cut short'); };
    const string = () => {
        let end = bytes.indexOf(0, at);
        if (end < 0) end = bytes.length;
        const value = (utf8 ? unicode : latin).decode(bytes.subarray(at, end));
        at = end + 1;
        return value;
    };
    while (at < bytes.length && pairs.length < 2e7) {
        let code;
        if (wide) { need(2); code = view.getInt16(at, true); at += 2; }
        else {
            need(1);
            code = bytes[at++];
            if (code === 255) { need(2); code = view.getInt16(at, true); at += 2; }
        }
        let value;
        const between = (low, high) => code >= low && code <= high;
        if (between(10, 59) || between(110, 149) || between(210, 239) || between(460, 469) || between(1010, 1059)) {
            need(8); value = view.getFloat64(at, true); at += 8;
        } else if (between(60, 79) || between(170, 179) || between(270, 289) || between(370, 389) || between(400, 409) || between(1060, 1070)) {
            need(2); value = view.getInt16(at, true); at += 2;
        } else if (between(90, 99) || between(420, 429) || between(440, 459) || code === 1071) {
            need(4); value = view.getInt32(at, true); at += 4;
        } else if (between(160, 169)) {
            need(8); value = Number(view.getBigInt64(at, true)); at += 8;
        } else if (between(290, 299)) {
            need(1); value = bytes[at++];
        } else if (between(310, 319) || code === 1004) {
            need(1); const length = bytes[at++]; need(length); at += length; value = '';
        } else {
            value = string();
        }
        if (pairs.length && pairs[pairs.length - 1][1] === '$ACADVER' && code === 1) utf8 = String(value) >= 'AC1021';
        pairs.push([code, String(value)]);
        if (code === 0 && value === 'EOF') break;
    }
    return pairs;
}

// AutoCAD's colour numbers: 1 to 9 by name, 10 to 249 as 24 hues in five
// shades each (full and half strength), 250 to 255 greys. 7 is black or
// white by the background, so it gets the viewer's own line colour.
function aciColour(n) {
    if (!Number.isInteger(n) || n < 1 || n > 255 || n === 7) return null;
    const named = { 1: 0xff0000, 2: 0xffff00, 3: 0x00ff00, 4: 0x00ffff, 5: 0x0000ff, 6: 0xff00ff, 8: 0x808080, 9: 0xc0c0c0 };
    if (named[n]) return named[n];
    if (n >= 250) return [0x333333, 0x505050, 0x696969, 0x828282, 0xbebebe, 0xffffff][n - 250];
    const hue = Math.floor((n - 10) / 10) * 15;
    const step = (n - 10) % 10;
    const value = [1, 1, 0.8, 0.8, 0.6, 0.6, 0.5, 0.5, 0.3, 0.3][step];
    const saturation = step % 2 ? 0.5 : 1;
    const f = (k) => {
        const h = (k + hue / 60) % 6;
        return value - value * saturation * Math.max(0, Math.min(h, 4 - h, 1));
    };
    return (Math.round(f(5) * 255) << 16) | (Math.round(f(3) * 255) << 8) | Math.round(f(1) * 255);
}
// A HATCH's boundary loops as lists of 2D points, read in order: each loop
// is a polyline (with bulges) or a run of edges (lines, arcs, elliptic arcs
// and splines). A clockwise arc or elliptic arc stores its angles mirrored.
function hatchLoops(data) {
    let at = data.findIndex(([code]) => code === 91);
    if (at < 0) return [];
    const loops = [];
    const count = Number(data[at][1]);
    at++;
    const take = (code) => {
        while (at < data.length && data[at][0] !== code) {
            // A code that starts the next loop or the hatch's tail means
            // this loop is short: stop rather than read into it.
            if (data[at][0] === 92 || data[at][0] === 75 || data[at][0] === 98) return null;
            at++;
        }
        if (at >= data.length) return null;
        return Number(data[at++][1]);
    };
    const angle = (degrees) => (degrees * Math.PI) / 180;
    for (let l = 0; l < count && l < 10000 && at < data.length; l++) {
        while (at < data.length && data[at][0] !== 92) at++;
        if (at >= data.length) break;
        const flags = Number(data[at++][1]);
        const points = [];
        if (flags & 2) {
            const hasBulge = take(72);
            const closed = take(73);
            const n = take(93);
            if (n === null) break;
            const vertices = [];
            for (let k = 0; k < n && at < data.length; k++) {
                const x = take(10); const y = take(20);
                if (!Number.isFinite(x) || !Number.isFinite(y)) break;
                let bulge = 0;
                if (hasBulge && data[at]?.[0] === 42) bulge = Number(data[at++][1]);
                vertices.push([x, y, bulge]);
            }
            for (let k = 0; k < vertices.length - (closed || vertices.length < 3 ? 0 : 1); k++) {
                const [ax, ay, bulge] = vertices[k];
                const [bx, by] = vertices[(k + 1) % vertices.length];
                points.push(...bulgedPoints([ax, ay], [bx, by], bulge).slice(points.length ? 1 : 0));
            }
        } else {
            const edges = take(93);
            if (edges === null) break;
            for (let e = 0; e < edges && e < 100000 && at < data.length; e++) {
                const type = take(72);
                let piece = [];
                if (type === 1) {
                    piece = [[take(10), take(20)], [take(11), take(21)]];
                } else if (type === 2 || type === 3) {
                    const cx = take(10); const cy = take(20);
                    let mx = 0; let my = 0;
                    if (type === 3) { mx = take(11); my = take(21); }
                    const size = take(40);
                    let from = angle(take(50)); let to = angle(take(51));
                    const ccw = take(73);
                    if (!Number.isFinite(from) || !Number.isFinite(to)) break;
                    if (!ccw) [from, to] = [-to, -from];
                    const turn = 2 * Math.PI;
                    from = ((from % turn) + turn) % turn;
                    to = ((to % turn) + turn) % turn;
                    if (to - from < 1e-9) to += turn;
                    const pieces = Math.max(4, Math.ceil((to - from) / (Math.PI / 32)));
                    const major = type === 2 ? [size, 0] : [mx, my];
                    const minor = type === 2 ? [0, size] : [-my * size, mx * size];
                    for (let k = 0; k <= pieces; k++) {
                        // An elliptic edge's ends are true angles, not the
                        // ellipse's own parameter.
                        const a = from + ((to - from) * k) / pieces;
                        const t = type === 3 && size ? Math.atan2(Math.sin(a) / size, Math.cos(a)) : a;
                        piece.push([cx + major[0] * Math.cos(t) + minor[0] * Math.sin(t), cy + major[1] * Math.cos(t) + minor[1] * Math.sin(t)]);
                    }
                    // A clockwise edge runs from its start the other way round.
                    if (!ccw) piece.reverse();
                } else if (type === 4) {
                    const degree = take(94);
                    take(73); take(74);
                    const nKnots = take(95); const nControl = take(96);
                    if (nKnots === null || nControl === null || nKnots > 100000 || nControl > 100000) break;
                    const knots = [];
                    for (let k = 0; k < nKnots; k++) knots.push(take(40));
                    const control = [];
                    const weights = [];
                    for (let k = 0; k < nControl; k++) {
                        control.push([take(10), take(20), 0]);
                        if (data[at]?.[0] === 42) weights.push(Number(data[at++][1]));
                    }
                    if (degree && control.length > degree && knots.length === control.length + degree + 1 && !knots.some((v) => v === null)) {
                        piece = nurbs(degree, knots, control, weights.length === control.length ? weights : null).map(([x, y]) => [x, y]);
                    } else piece = control.map(([x, y]) => [x, y]);
                } else break;
                if (piece.some(([x, y]) => x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y))) break;
                points.push(...piece);
            }
        }
        if (points.length >= 2) loops.push(points);
        // The objects the boundary came from (97, then that many 330s).
        if (data[at]?.[0] === 97) at++;
    }
    return loops;
}

// The points between two polyline vertices with a bulge (the tangent of a
// quarter of the arc's angle; 0 is straight).
function bulgedPoints(a, b, bulge) {
    if (!bulge) return [a, b];
    const angle = 4 * Math.atan(bulge);
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!chord) return [a, b];
    const left = [-(b[1] - a[1]) / chord, (b[0] - a[0]) / chord];
    const off = chord / 2 / Math.tan(angle / 2);
    const c = [(a[0] + b[0]) / 2 + left[0] * off, (a[1] + b[1]) / 2 + left[1] * off];
    const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const from = Math.atan2(a[1] - c[1], a[0] - c[0]);
    const pieces = Math.max(2, Math.ceil(Math.abs(angle) / (Math.PI / 32)));
    return Array.from({ length: pieces + 1 }, (_, k) => (k === pieces ? b
        : [c[0] + r * Math.cos(from + (angle * k) / pieces), c[1] + r * Math.sin(from + (angle * k) / pieces)]));
}

// Points along a NURBS curve, by de Boor's algorithm.
function nurbs(degree, knots, control, weights) {
    const start = knots[degree];
    const end = knots[knots.length - degree - 1];
    const pieces = Math.min(400, Math.max(16, control.length * 8));
    const w = weights || control.map(() => 1);
    const out = [];
    for (let k = 0; k <= pieces; k++) {
        const t = k === pieces ? end - 1e-9 * (end - start) : start + ((end - start) * k) / pieces;
        let span = degree;
        while (span < control.length - 1 && knots[span + 1] <= t) span++;
        const d = [];
        for (let j = 0; j <= degree; j++) {
            const i = span - degree + j;
            const [x, y, z] = control[i];
            d.push([x * w[i], y * w[i], z * w[i], w[i]]);
        }
        for (let r = 1; r <= degree; r++) {
            for (let j = degree; j >= r; j--) {
                const i = span - degree + j;
                const denominator = knots[i + degree - r + 1] - knots[i];
                const a = denominator ? (t - knots[i]) / denominator : 0;
                d[j] = d[j].map((v, m) => (1 - a) * d[j - 1][m] + a * v);
            }
        }
        const [x, y, z, h] = d[degree];
        out.push([x / h, y / h, z / h]);
    }
    return out;
}
