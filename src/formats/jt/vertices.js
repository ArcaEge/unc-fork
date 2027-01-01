// What a mesh has at each of its points: where it is, which way it faces and
// its colour. Each is kept to only as many steps between the least and the most
// as its writer chose, or whole.

import { numbers } from './packets.js';

const DAMAGED = "it's damaged: a mesh in it has more or fewer points than it says";
const fail = () => { throw new Error(DAMAGED); };

// A range and how many bits a step in it takes.
const rangeOf = (cursor) => ({ low: cursor.f32(), high: cursor.f32(), bits: cursor.u8() });

const packed = (cursor, count, from) => {
    const list = numbers(cursor, from);
    if (list.length !== count) fail();
    return list;
};

// `count` points of as many numbers as there are ranges, one list for each.
function stepped(cursor, count, ranges) {
    const out = new Float32Array(count * ranges.length);
    for (const [c, { low, high, bits }] of ranges.entries()) {
        const list = packed(cursor, count, 'last');
        const step = (high - low) / (2 ** Math.min(32, bits) - 1);
        for (let k = 0; k < count; k++) out[k * ranges.length + c] = low + (list[k] >>> 0) * step;
    }
    return out;
}

// The same as plain 32-bit numbers, before version 10 with what comes before
// the last 23 bits of each in a list of its own.
function whole(cursor, count, size, from) {
    const bits = new Int32Array(count * size);
    for (let c = 0; c < size; c++) {
        const high = packed(cursor, count, from);
        const low = cursor.major < 10 ? packed(cursor, count, from) : null;
        for (let k = 0; k < count; k++) bits[k * size + c] = low ? (high[k] << 23) | low[k] : high[k];
    }
    return new Float32Array(bits.buffer);
}

// ---------- directions ----------

// A direction is one of eight corners of a ball, one of six wedges in it, and
// how far along and up that wedge (Deering's way), each in `bits` steps.
const STEEPEST = 0.615479709;
const ORDER = [[0, 1, 2], [2, 1, 0], [1, 2, 0], [1, 0, 2], [2, 0, 1], [0, 2, 1]];

function directions(count, bits, partOf) {
    const out = new Float32Array(count * 3);
    const steps = 2 ** bits;
    const part = [0, 0, 0, 0];
    for (let k = 0; k < count; k++) {
        partOf(k, part);
        const [wedge, corner, along, up] = part;
        const a = Math.asin(Math.tan((STEEPEST * (steps - along - (wedge & 1))) / steps));
        const b = (STEEPEST * up) / steps;
        const own = [Math.cos(b) * Math.cos(a), Math.sin(b), Math.cos(b) * Math.sin(a)];
        const order = ORDER[wedge] || ORDER[0];
        for (let c = 0; c < 3; c++) out[k * 3 + c] = corner & (4 >> c) ? own[order[c]] : -own[order[c]];
    }
    return out;
}

const apart = (cursor, count, bits, from) => {
    const lists = [0, 1, 2, 3].map(() => packed(cursor, count, from));
    return directions(count, bits, (k, out) => { for (let c = 0; c < 4; c++) out[c] = lists[c][k]; });
};

const bitsOf = (bits) => (bits <= 13 ? bits : fail());

// ---------- version 8 ----------

export function oldPoints(cursor) {
    const ranges = [rangeOf(cursor), rangeOf(cursor), rangeOf(cursor)];
    return stepped(cursor, cursor.many(), ranges);
}

export function oldNormals(cursor) {
    const bits = bitsOf(cursor.u8());
    return apart(cursor, cursor.many(), bits, 'last');
}

export function oldTextures(cursor) {
    const ranges = [rangeOf(cursor), rangeOf(cursor)];
    stepped(cursor, cursor.many(), ranges);
}

export function oldColours(cursor) {
    const { ranges, hsv } = colourRanges(cursor);
    return inRgb(stepped(cursor, cursor.many(), ranges), 4, hsv);
}

// ---------- versions 9 and 10 ----------

export function points(cursor) {
    const count = cursor.many();
    const size = cursor.u8();
    if (size !== 3) fail();
    const ranges = [rangeOf(cursor), rangeOf(cursor), rangeOf(cursor)];
    const out = ranges[0].bits ? stepped(cursor, count, ranges) : whole(cursor, count, 3, 'last');
    cursor.u32();
    return out;
}

export function normals(cursor) {
    const count = cursor.many();
    if (cursor.u8() !== 3) fail();
    const bits = bitsOf(cursor.u8());
    let out;
    if (!bits) out = whole(cursor, count, 3, null);
    else if (cursor.major < 10) out = apart(cursor, count, bits, null);
    else {
        const list = packed(cursor, count, null);
        const mask = 2 ** bits - 1;
        out = directions(count, bits, (k, part) => {
            const code = list[k];
            part[0] = (code / 2 ** (2 * bits + 3)) & 7;
            part[1] = (code >>> (2 * bits)) & 7;
            part[2] = (code >>> bits) & mask;
            part[3] = code & mask;
        });
    }
    cursor.u32();
    return out;
}

// Red, green and blue of each, from 0 to 1.
export function colours(cursor) {
    const count = cursor.many();
    const size = cursor.u8();
    if (size !== 3 && size !== 4) fail();
    let out;
    if (!cursor.u8()) out = inRgb(whole(cursor, count, size, cursor.major < 10 ? 'last' : null), size, false);
    else {
        const { ranges, hsv } = colourRanges(cursor);
        if (cursor.major < 10) out = inRgb(stepped(cursor, count, ranges), 4, hsv);
        else {
            // All of a colour's parts are in one number, the last in its lowest bits.
            const list = packed(cursor, count, null);
            const all = new Float32Array(count * 4);
            for (let k = 0; k < count; k++) {
                let code = list[k] >>> 0;
                for (let c = size - 1; c >= 0; c--) {
                    const { low, high, bits } = ranges[c];
                    const most = 2 ** bits - 1;
                    all[k * 4 + c] = low + ((high - low) * (code & most)) / (most || 1);
                    code = Math.floor(code / 2 ** bits);
                }
            }
            out = inRgb(all, 4, hsv);
        }
    }
    cursor.u32();
    return out;
}

// By hue, strength and brightness, or by red, green and blue.
function colourRanges(cursor) {
    const hsv = cursor.u8() === 1;
    const ranges = hsv ? [6, 1, 1, 1].map((high) => ({ low: 0, high, bits: cursor.u8() })) : [0, 1, 2, 3].map(() => rangeOf(cursor));
    return { ranges, hsv };
}

function inRgb(list, size, hsv) {
    const count = list.length / size;
    const out = new Float32Array(count * 3);
    for (let k = 0; k < count; k++) {
        let own = list.subarray(k * size, k * size + 3);
        if (hsv) {
            const [h, s, v] = own;
            own = [5, 3, 1].map((n) => { const at = (n + h + 6) % 6; return v - v * s * Math.max(0, Math.min(at, 4 - at, 1)); });
        }
        for (let c = 0; c < 3; c++) out[k * 3 + c] = Math.min(1, Math.max(0, own[c]));
    }
    return out;
}
