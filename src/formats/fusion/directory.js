// Where each record of a segment is and what class it is of, from the
// MetaStream.dat beside it. The classes are numbered anew in each file, but
// their GUIDs stay the same, so they are looked up by those.

const ascii = new TextDecoder('latin1');
const GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// The first class listed is number 256.
const FIRST_CLASS = 256;

// { of(guid): the ids of a class's records, classOf(id): the start of its
// GUID in capitals, versionOf(guid), start(id) and end(id): where its record
// is }, or null for a stream that isn't laid out as expected. A class is named
// by the first eight digits of its GUID.
export function readDirectory(meta, segment) {
    const view = new DataView(meta.buffer, meta.byteOffset, meta.byteLength);
    let at = 0;
    const word = () => { at += 4; return view.getUint32(at - 4, true); };
    const id = () => { at += 8; return view.getUint32(at - 8, true) + view.getUint32(at - 4, true) * 2 ** 32; };
    const text = () => {
        const length = word();
        if (length > 4096 || at + length > meta.length) throw new Error('not a string');
        at += length;
        return ascii.decode(meta.subarray(at - length, at));
    };
    const skipIds = () => { const count = word(); at += count * 8; };
    const table = () => {
        const count = word();
        if (at + count * 16 > meta.length) throw new Error('not a table');
        return Array.from({ length: count }, () => [id(), id()]);
    };
    try {
        // Past the first numbers, which differ in how many there are, to the
        // length of the first class's GUID. (An earlier 36 is that of a GUID
        // in UTF-16.)
        while (at + 40 <= meta.length && !(view.getUint32(at, true) === 36 && GUID.test(ascii.decode(meta.subarray(at + 4, at + 40))))) at++;
        if (at + 40 > meta.length) return null;
        at -= 4;
        const classes = Array.from({ length: Math.min(word(), 744) }, () => {
            const guid = text().slice(0, 8).toUpperCase();
            text();
            const version = word();
            text();
            skipIds();
            return { guid, version };
        });
        skipIds();
        const starts = table();
        const second = table();
        const digits = (from) => Number(ascii.decode(segment.subarray(from + 4, from + 7)));
        const all = [...starts, ...second].map(([, from]) => from).sort((a, b) => a - b);
        const ends = new Map(all.map((from, k) => [from, all[k + 1] ?? segment.length]));
        const records = new Map();
        const byClass = new Map();
        for (const [own, from] of starts) {
            const guid = from + 15 <= segment.length ? classes[digits(from) - FIRST_CLASS]?.guid : null;
            if (!guid) continue;
            records.set(own, { from, guid });
            if (!byClass.has(guid)) byClass.set(guid, []);
            byClass.get(guid).push(own);
        }
        return {
            of: (guid) => byClass.get(guid) || [],
            classOf: (own) => records.get(own)?.guid ?? null,
            versionOf: (guid) => classes.find((one) => one.guid === guid)?.version ?? null,
            start: (own) => records.get(own)?.from ?? -1,
            end: (own) => ends.get(records.get(own)?.from) ?? -1,
        };
    } catch {
        return null;
    }
}
