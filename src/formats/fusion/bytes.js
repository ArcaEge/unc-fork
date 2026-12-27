// Finding things in Fusion's undocumented streams: length-prefixed labels,
// plain text and tags.

export const utf16 = new TextDecoder('utf-16le');

// The string at `at`, a u32 length and then UTF-16, and where it ends. Null when
// it is over 64 characters, or isn't `expected`.
export function readString(view, at, expected) {
    const length = view.getUint32(at, true);
    if (length > 64 || at + 4 + length * 2 > view.byteLength) return null;
    const text = utf16.decode(new Uint8Array(view.buffer, view.byteOffset + at + 4, length * 2));
    if (expected && text !== expected) return null;
    return { text, end: at + 4 + length * 2 };
}

// The scene graph and the design segment both write strings as a u32 length
// then UTF-16. Walking the buffer once for every length-prefixed ASCII string
// in `wanted` gives each one's position, in file order.
export function findLabels(bytes, wanted) {
    const found = [];
    const lengths = new Set([...wanted].map((label) => label.length));
    for (let i = 0; i + 8 < bytes.length; i++) {
        const length = bytes[i];
        if (!lengths.has(length) || bytes[i + 1] || bytes[i + 2] || bytes[i + 3] || bytes[i + 5]) continue;
        const start = i + 4;
        if (start + length * 2 > bytes.length) continue;
        let label = '';
        for (let k = 0; k < length; k++) {
            const lo = bytes[start + k * 2];
            if (bytes[start + k * 2 + 1] || lo < 0x20 || lo > 0x7e) { label = null; break; }
            label += String.fromCharCode(lo);
        }
        if (label && wanted.has(label)) found.push({ label, at: i, end: start + length * 2 });
    }
    return found;
}

// The id of an appearance or a physical material, written as a string at `at`:
// a GUID in capitals, then "_Post2015" for each time Fusion converted it, which
// can be hundreds. Gives the GUID and where the string ends, or null.
const LOOK = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/;
const CONVERTED = '_Post2015';
export function lookIdAt(bytes, view, at) {
    if (at < 0 || at + 76 > bytes.length) return null;
    const length = view.getUint32(at, true);
    const end = at + 4 + length * 2;
    if (length < 36 || (length - 36) % CONVERTED.length || length > 65536 || end > bytes.length || bytes[at + 5]) return null;
    const id = utf16.decode(bytes.subarray(at + 4, at + 76));
    if (!LOOK.test(id)) return null;
    for (let k = 36; k < length; k++) {
        if (view.getUint16(at + 4 + k * 2, true) !== CONVERTED.charCodeAt((k - 36) % CONVERTED.length)) return null;
    }
    return { id, end };
}

export function findAscii(bytes, text, from = 0) {
    const first = text.charCodeAt(0);
    for (let i = bytes.indexOf(first, from); i >= 0; i = bytes.indexOf(first, i + 1)) {
        let k = 1;
        while (k < text.length && bytes[i + k] === text.charCodeAt(k)) k++;
        if (k === text.length) return i;
    }
    return -1;
}

const isDigit = (byte) => byte >= 0x30 && byte <= 0x39;

// Where every class tag starts, in order. Looked for once in each segment.
const tagged = new WeakMap();
export function tagsIn(segment) {
    let tags = tagged.get(segment);
    if (!tags) {
        tags = [];
        for (let at = 0; at + 7 <= segment.length; at++) if (segment[at] === 3 && isTag(segment, at)) tags.push(at);
        tagged.set(segment, tags);
    }
    return tags;
}

// True when a class tag (u32 3 and three ASCII digits) starts at `at`.
// Any tag when `digits` is left out.
export function isTag(segment, at, digits) {
    if (segment[at] !== 3 || segment[at + 1] || segment[at + 2] || segment[at + 3]) return false;
    if (!digits) return isDigit(segment[at + 4]) && isDigit(segment[at + 5]) && isDigit(segment[at + 6]);
    return segment[at + 4] === digits.charCodeAt(0) && segment[at + 5] === digits.charCodeAt(1) && segment[at + 6] === digits.charCodeAt(2);
}

// Where `text` is written in UTF-16 between `from` and `to`, or -1.
export function findUtf16(bytes, text, from, to) {
    const end = Math.min(bytes.length, to) - text.length * 2;
    // The byte where the last letter would be says how far on the next place
    // to look can be (Horspool's search): to where the text has that byte.
    const last = text.length * 2 - 2;
    const steps = new Uint8Array(256).fill(Math.min(255, Math.max(1, last + 1)));
    if (last > 0) steps[0] = 1;
    for (let k = 0; k < text.length - 1; k++) steps[text.charCodeAt(k) & 255] = Math.min(255, last - k * 2);
    for (let at = from; at <= end; at += steps[bytes[at + last]]) {
        let k = 0;
        while (k < text.length && bytes[at + k * 2] === text.charCodeAt(k) && bytes[at + k * 2 + 1] === 0) k++;
        if (k === text.length) return at;
    }
    return -1;
}


// A .f3d keeps the design in a folder of its own, "FusionAssetName[Active]".
// What was made from it can be beside it in folders with the same files inside,
// such as a simplified copy for a simulation, with other names and a timeline
// of its own. So only the design's own files are looked through.
export function designEntries(entries) {
    const folder = [...entries.keys()].map((name) => name.split('/')).find(([first, ...rest]) => rest.length && first.endsWith('[Active]'))?.[0];
    return folder ? new Map([...entries].filter(([name]) => !name.includes('/') || name.startsWith(`${folder}/`))) : entries;
}

export function entryEnding(entries, suffix) {
    for (const [name, entry] of entries) if (name.endsWith(suffix)) return entry;
    return null;
}
