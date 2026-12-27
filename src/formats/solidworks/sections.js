// The named, deflated sections a SolidWorks file is made of.

import { unescape } from '../../core/names.js';

const MARKER = [0x14, 0x00, 0x06, 0x00, 0x08, 0x00];
// Names are saved with each byte's two halves swapped.
const swap = (byte) => ((byte << 4) | (byte >> 4)) & 0xff;

async function inflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

// The file's sections, by name. A name can appear more than once, since the
// file also keeps short records about its sections that look the same, so
// each name keeps every candidate and the first that unpacks is used.
export function listSections(bytes) {
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
        throw new Error('it was saved by SolidWorks 2014 or older, which this preview can\'t read');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sections = new Map();
    for (let at = 0; at + 26 < bytes.length; at++) {
        if (bytes[at] !== MARKER[0] || bytes[at + 1] || bytes[at + 2] !== MARKER[2] || bytes[at + 3]
            || bytes[at + 4] !== MARKER[4] || bytes[at + 5]) continue;
        const compressed = view.getUint32(at + 14, true);
        const size = view.getUint32(at + 18, true);
        const nameLength = view.getUint32(at + 22, true);
        const start = at + 26 + nameLength;
        if (!nameLength || nameLength > 256 || start + compressed > bytes.length || !size) continue;
        let name = '';
        for (let k = 0; k < nameLength; k++) name += String.fromCharCode(swap(bytes[at + 26 + k]));
        if (!/^[\x20-\x7e]+$/.test(name)) continue;
        if (!sections.has(name)) sections.set(name, []);
        sections.get(name).push({ data: bytes.subarray(start, start + compressed), compressed, size });
    }
    if (!sections.size) throw new Error("it isn't a SolidWorks file this preview can read");
    return sections;
}

export async function section(sections, name) {
    const found = [...(sections.get(name) || [])].sort((a, b) => b.compressed - a.compressed);
    for (const candidate of found) {
        try {
            const data = await inflate(candidate.data);
            if (data.length === candidate.size) return data;
        } catch {
            // Not this one.
        }
    }
    return null;
}

export const attributes = (text) => Object.fromEntries([...text.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, unescape(value)]));

// Length-prefixed UTF-16 strings (ff fe ff, a length byte, the text), each
// with where it starts.
export function strings(bytes) {
    const out = [];
    for (let at = 0; at + 4 < bytes.length; at++) {
        if (bytes[at] !== 0xff || bytes[at + 1] !== 0xfe || bytes[at + 2] !== 0xff) continue;
        const length = bytes[at + 3];
        if (!length || at + 4 + length * 2 > bytes.length) continue;
        let text = '';
        for (let k = 0; k < length; k++) text += String.fromCharCode(bytes[at + 4 + k * 2] | (bytes[at + 5 + k * 2] << 8));
        out.push({ at, text });
        at += 3 + length * 2;
    }
    return out;
}

export function find(bytes, needle, from = 0) {
    // The typed array's own indexOf finds each candidate first byte.
    for (let at = bytes.indexOf(needle[0], from); at >= 0 && at + needle.length <= bytes.length; at = bytes.indexOf(needle[0], at + 1)) {
        let k = 1;
        while (k < needle.length && bytes[at + k] === needle[k]) k++;
        if (k === needle.length) return at;
    }
    return -1;
}
