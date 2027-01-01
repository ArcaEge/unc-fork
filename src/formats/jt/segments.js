// A JT file's pieces. It starts with its version and where its list of segments
// is, and a segment is found by its name, a GUID. What is in one is a list of
// elements, each with what type it is, how long, and its number.

import { unxz } from '../../core/lzma.js';
import { Cursor } from './cursor.js';

// Which types of segment can be packed as a whole.
const PACKED = new Set([1, 2, 3, 4, 17, 18, 20, 24, 30]);
const END = 'f'.repeat(32);
// An element's header after its length: its type, what kind of thing it is, its number.
const HEADER = 21;
// No segment is believed to unpack to more.
const MOST = 2 ** 30;

export function fileOf(bytes) {
    const text = String.fromCharCode(...bytes.subarray(0, 80));
    const major = Number(/Version\s+(\d+)\.\d+/.exec(text)?.[1]);
    if (!major) throw new Error("it isn't a JT file, or it's damaged");
    if (major < 8 || major > 10) throw new Error(`it's in version ${major} of JT, and only 8 to 10 can be read`);
    const little = bytes[80] === 0;
    const start = new Cursor(bytes, little, major);
    start.skip(85);
    const list = start.offset();
    const root = start.guid();
    const segments = new Map();
    start.at = 0;
    start.skip(list);
    for (let left = start.count(major < 10 ? 28 : 32); left > 0; left--) {
        const id = start.guid();
        const segment = { at: start.offset(), length: start.u32(), type: start.u32() >>> 24 };
        if (!segments.has(id)) segments.set(id, segment);
    }
    // What is in a segment, or null for one that isn't there.
    const open = async (id) => {
        const segment = segments.get(id);
        if (!segment || segment.at + segment.length > bytes.length || segment.length < 24) return null;
        const cursor = new Cursor(bytes.subarray(segment.at, segment.at + segment.length), little, major);
        cursor.skip(24);
        if (!PACKED.has(segment.type)) return inside(cursor, cursor.take(cursor.left));
        const way = cursor.u32();
        const length = cursor.i32() - 1;
        const method = cursor.u8();
        const raw = cursor.take(way === 2 || way === 3 ? length : cursor.left);
        if (way === 2 && method === 2) return inside(cursor, await inflate(raw));
        if (way === 3 && method === 3) return inside(cursor, await unxz(raw, MOST));
        return inside(cursor, raw);
    };
    return { major, text, root, open, typeOf: (id) => segments.get(id)?.type };
}

const inside = ({ little, major }, bytes) => new Cursor(bytes, little, major);

export async function inflate(raw) {
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate'));
    const parts = [];
    let size = 0;
    const reader = stream.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MOST) { await reader.cancel(); throw new Error('a part of it is too large to preview here'); }
        parts.push(value);
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length; }
    return out;
}

// The elements from here to the mark that ends them, or to the end.
export function* elementsOf(cursor) {
    while (cursor.left >= 20) {
        const length = cursor.i32();
        const from = cursor.at;
        const type = cursor.guid();
        if (type === END) return;
        if (length < HEADER || length > cursor.left + 16) return;
        cursor.u8();
        const id = cursor.i32();
        const body = new Cursor(cursor.bytes.subarray(from + HEADER, from + length), cursor.little, cursor.major);
        cursor.at = from + length;
        yield { type, id, body };
    }
}
