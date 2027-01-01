// The mesh in a shape's segment: triangles, or lines.

import { numbers } from './packets.js';
import { readWalk, walk } from './topology.js';
import { colours, normals, oldColours, oldNormals, oldPoints, oldTextures, points } from './vertices.js';
import { Cursor } from './cursor.js';
import { elementsOf, inflate } from './segments.js';

const TRIANGLES = ['10dd10ab2ac811d19b6b0080c7bb5997', '10dd109f2ac811d19b6b0080c7bb5997'];
const LINES = '10dd10a12ac811d19b6b0080c7bb5997';

// { position, normal, colour, index, faces }, where the first three have three
// numbers for each of a triangle's corners' own numbers in `index` and `faces`
// the number of the face that each triangle is in, or { lines, lineStarts }, or
// null for what is neither.
export async function shapeIn(cursor) {
    for (const { type, body } of elementsOf(cursor)) {
        const lines = type === LINES;
        if (!lines && !TRIANGLES.includes(type)) continue;
        if (body.major < 9) return oldShape(body, lines);
        return lines ? linesIn(body) : meshIn(body);
    }
    return null;
}

// ---------- version 8: strips of triangles ----------

async function oldShape(cursor, lines) {
    // The element's own version, what there is at each point, and how finely.
    cursor.skip(2 + 4 + 2 + 2);
    const has = { normals: cursor.u8(), textures: cursor.u8(), colours: cursor.u8() };
    const bits = cursor.u8();
    cursor.skip(3);
    const starts = numbers(cursor, 'stride');
    if (bits) {
        const position = oldPoints(cursor);
        const normal = has.normals ? oldNormals(cursor) : null;
        if (has.textures) oldTextures(cursor);
        const colour = has.colours ? oldColours(cursor) : null;
        return fromStrips({ starts, corners: numbers(cursor, 'strip'), position, normal, colour }, lines);
    }
    // Kept whole, each corner has its texture, colour, normal and place, in that
    // order, and all of them are packed with zlib if that made them smaller.
    const size = cursor.i32();
    const packed = cursor.i32();
    const raw = cursor.take(packed > 0 ? packed : Math.abs(packed || size));
    const all = new Cursor(packed > 0 ? await inflate(raw) : raw, cursor.little, cursor.major);
    const count = starts[starts.length - 1];
    const before = (has.textures ? 2 : 0) + (has.colours ? 3 : 0);
    const each = before + (has.normals ? 3 : 0) + 3;
    if (!(count > 0)) return null;
    const list = new Float32Array(all.words(count * each).buffer);
    const part = (from) => {
        const out = new Float32Array(count * 3);
        for (let k = 0; k < count; k++) for (let c = 0; c < 3; c++) out[k * 3 + c] = list[k * each + from + c];
        return out;
    };
    return fromStrips({
        starts, corners: null, position: part(each - 3),
        normal: has.normals ? part(before) : null,
        colour: has.colours ? part(has.textures ? 2 : 0) : null,
    }, lines);
}

function fromStrips({ starts, corners, position, normal, colour }, lines) {
    const count = position.length / 3;
    const pointAt = (k) => (corners ? corners[k] : k);
    const most = corners ? corners.length : count;
    const known = (k) => k >= 0 && k < count;
    if (lines) {
        const out = { lines: [], lineStarts: [] };
        for (let s = 0; s + 1 < starts.length; s++) {
            out.lineStarts.push(out.lines.length / 6);
            for (let k = Math.max(0, starts[s]); k + 1 < Math.min(most, starts[s + 1]); k++) {
                const [a, b] = [pointAt(k), pointAt(k + 1)];
                if (known(a) && known(b)) out.lines.push(...position.subarray(a * 3, a * 3 + 3), ...position.subarray(b * 3, b * 3 + 3));
            }
        }
        return { lines: Float32Array.from(out.lines), lineStarts: out.lineStarts };
    }
    const index = [];
    for (let s = 0; s + 1 < starts.length; s++) {
        for (let k = Math.max(0, starts[s]); k + 2 < Math.min(most, starts[s + 1]); k++) {
            // Every second triangle of a strip goes round the other way.
            const odd = (k - starts[s]) & 1;
            const [a, b, c] = [pointAt(k), pointAt(k + 1 + odd), pointAt(k + 2 - odd)];
            if (known(a) && known(b) && known(c) && a !== b && b !== c && a !== c) index.push(a, b, c);
        }
    }
    return { position, normal: normal?.length === position.length ? normal : null, colour: colour?.length === position.length ? colour : null, index, faces: null };
}

// ---------- versions 9 and 10 ----------

// What there is at each point, one bit for each.
const PLACE = 7;
const NORMAL = 8;
const COLOUR = 0x30;

function head(cursor) {
    cursor.version();
    cursor.version();
    cursor.skip(8);
}

function meshIn(cursor) {
    head(cursor);
    // (Since 10 the mesh is an element of its own in this one.)
    if (cursor.major >= 10) cursor.skip(4 + 16 + 1 + 4);
    cursor.version();
    cursor.skip(4);
    cursor.version();
    const steps = readWalk(cursor);
    const at = pointData(cursor, () => cursor.i32() && cursor.i32());
    if (!at) return null;
    const { groups, starts, points: corners, records } = walk(steps, cursor.major);
    return unfolded(at, groups, starts, corners, records);
}

// The places, and the normals and colours where there are any.
function pointData(cursor, count, lengths = null) {
    const has = cursor.little ? cursor.u32() : (cursor.skip(4), cursor.u32());
    if (cursor.little) cursor.skip(4);
    cursor.skip(4);
    count();
    if (!(has & PLACE)) return null;
    const repeat = lengths?.();
    const position = points(cursor);
    const normal = has & NORMAL ? normals(cursor) : null;
    let colour = null;
    // (A mesh is worth having without its colours.)
    try { if (has & COLOUR) colour = colours(cursor); } catch { /* */ }
    return { position, normal, colour, repeat };
}

// Each corner with its point's place and its record's normal and colour.
function unfolded({ position, normal, colour }, groups, starts, corners, records) {
    const count = position.length / 3;
    const index = [];
    const faces = [];
    for (const [p, group] of groups.entries()) {
        const from = starts[p];
        for (let k = from + 1; k + 1 < starts[p + 1]; k++) {
            if (corners[from] >= count || corners[k] >= count || corners[k + 1] >= count) continue;
            index.push(from, k, k + 1);
            faces.push(group);
        }
    }
    const spread = (list, by) => {
        if (!list) return null;
        const out = new Float32Array(corners.length * 3);
        for (let k = 0; k < corners.length; k++) for (let c = 0; c < 3; c++) out[k * 3 + c] = list[by[k] * 3 + c] || 0;
        return out;
    };
    return { position: spread(position, corners), normal: spread(normal, records), colour: spread(colour, records), index, faces };
}

// Lines: where each starts among the corners, and each corner's own point.
function linesIn(cursor) {
    head(cursor);
    cursor.version();
    cursor.skip(4);
    cursor.version();
    cursor.skip(12);
    numbers(cursor, 'last');
    const starts = numbers(cursor, 'last');
    const corners = numbers(cursor, 'last');
    cursor.u32();
    const at = pointData(cursor, () => cursor.i32(), () => { const list = numbers(cursor); cursor.u32(); return list; });
    if (!at) return null;
    // (A place that several have is there once, with how many.)
    const placeOf = [];
    at.repeat.forEach((times, k) => { for (let t = 0; t < times && placeOf.length < corners.length * 2 + 1; t++) placeOf.push(k); });
    return fromStrips({ starts, corners: corners.map((k) => placeOf[k] ?? -1), position: at.position, normal: null, colour: null }, true);
}
