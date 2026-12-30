// The start of a Parasolid file: lines of text about it, which programs may
// leave out, and then the "transmit", whose first words say which form it is in
// and which version's schema it goes by.

import { OLDEST } from '../../kernels/parasolid-schema.js';

const latin = new TextDecoder('latin1');
// The lines of text are far shorter than this.
const HEAD = 65536;
const END = '**END_OF_HEADER';

// { transmit, version, schema, about }: the bytes from the transmit on (as
// text, without its line breaks), the version of Parasolid that wrote it, the
// version whose layout it goes by (null where its nodes say how theirs differs
// from the base schema's), and the lines of text as a map.
export function readHeader(bytes) {
    const head = latin.decode(bytes.subarray(0, HEAD));
    const end = head.indexOf(END);
    const from = end < 0 ? Math.max(0, head.search(/\S/)) : head.indexOf('\n', end) + 1;
    const about = new Map(end < 0 ? [] : [...head.slice(0, end).replace(/\r?\n/g, '').matchAll(/([A-Z_]+)=([^;]*);/g)].map(([, key, value]) => [key, value.trim()]));
    let transmit = bytes.subarray(from);
    if (transmit[0] === 0x54) transmit = oneLine(transmit);
    const { version, layout, embedded } = schemaOf(transmit);
    if (layout < OLDEST) throw new Error('it was saved by a version of Parasolid older than 7, which this preview can\'t read. Saving it again from a newer program would help');
    return { transmit, version, schema: embedded ? null : layout, about };
}

// (A loop, as `filter` takes many times as long over a big file.)
function oneLine(bytes) {
    const out = new Uint8Array(bytes.length);
    let n = 0;
    for (let k = 0; k < bytes.length; k++) {
        const byte = bytes[k];
        if (byte !== 10 && byte !== 13) out[n++] = byte;
    }
    return out.slice(0, n);
}

// The schema a transmit names, such as SCH_3701212_37102_13006: the version
// that wrote it, the one whose layout it has, and where its nodes say how that
// differs from another, that other.
function schemaOf(bytes) {
    const start = latin.decode(bytes.subarray(0, 4096));
    let schema = '';
    if (start[0] === 'T') {
        // Each string follows its length and a space.
        const words = /^T\s*(\d+) /.exec(start);
        const next = words && /^\s*(\d+) /.exec(start.slice(words[0].length + Number(words[1])));
        if (next) schema = start.slice(words[0].length + Number(words[1]) + next[0].length).slice(0, Number(next[1]));
    } else if (start.startsWith('PS') || start[0] === 'B') {
        // The same with the length as four bytes, the big end first or last.
        const little = start[0] === 'B';
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const at = little ? 1 : 2;
        const second = at + 4 + (bytes.length > at + 4 ? view.getUint32(at, little) : 0);
        if (second + 4 < start.length) schema = start.slice(second + 4).slice(0, view.getUint32(second, little));
    }
    const found = /^SCH_(\d+)_(\d+)(_\d+)?$/.exec(schema);
    if (!found) throw new Error("it isn't a Parasolid file, or it's damaged");
    return { version: Number(found[1]), layout: Number(found[2]), embedded: Boolean(found[3]) };
}

// What the header says about the file, for its details.
export function detailsOf({ version, about }) {
    const real = (key) => {
        const value = about.get(key) || '';
        return /^(unknown|none|)$/i.test(value) ? '' : value;
    };
    // SolidWorks puts its build after its name.
    const program = real('APPL').replace(/-\d{7}$/, '');
    return [
        ...(real('DATE') ? [['Created', real('DATE').replace(/^(\d{4}-\d\d-\d\d)T/, '$1 ')]] : []),
        ...(program ? [['Made with', program]] : []),
        ['Parasolid version', `${Math.floor(version / 100000)}.${Math.floor(version / 1000) % 100}`],
    ];
}
