// Unpacks LZMA, which 7-Zip and others can use inside a zip (method 14), and xz,
// which JT files have inside them.
//
// What comes out is also what it copies from, however far back, so it is done
// here and not in Rust, which would need a second copy of up to the whole file.

const DAMAGED = "it's damaged: the packed data doesn't add up";

// How much is unpacked before the page gets a turn.
const TURN = 1 << 20;

const PROBS = 1846;
const [REP, REP0, REP1, REP2, REP0_LONG, SLOTS, SPECIAL, ALIGN, LENGTH, REP_LENGTH, LITERAL] = [192, 204, 216, 228, 240, 432, 688, 802, 818, 1332, PROBS];

// A zip entry's data: a version, the length of the properties, the properties
// (lc, lp and pb in one byte, then the size of the dictionary) and the stream.
// `size` is what the archive says will come out. It isn't trusted with memory.
export async function unlzma(raw, size) {
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    if (raw.length < 14 || view.getUint16(2, true) < 5 || raw[4] >= 225) throw new Error(DAMAGED);
    const lc = raw[4] % 9;
    const lp = Math.floor(raw[4] / 9) % 5;
    const pb = Math.floor(raw[4] / 45);
    const start = 4 + view.getUint16(2, true);
    if (raw.length < start + 5 || raw[start] !== 0) throw new Error(DAMAGED);

    const probs = new Uint16Array(LITERAL + (0x300 << (lc + lp))).fill(1024);
    const state = { at: start + 5, range: 0xffffffff, code: view.getUint32(start + 1), length: 0, kind: 0, reps: [0, 0, 0, 0], over: false };
    let out = new Uint8Array(Math.min(size, raw.length * 16 + 65536));
    while (!state.over) {
        // (A copy is at most 273 long, so one that starts in the room left ends in it.)
        if (out.length - state.length < 273 && out.length < size) {
            const grown = new Uint8Array(Math.min(size, out.length * 2 + 273));
            grown.set(out);
            out = grown;
        }
        const full = out.length === size;
        const until = Math.min(state.length + TURN, full ? size : out.length - 272);
        run(raw, out, probs, state, until, lc, (1 << lp) - 1, (1 << pb) - 1);
        if (state.length >= size) break;
        if (!state.over) await new Promise((resolve) => { setTimeout(resolve); });
    }
    if (state.length !== size) throw new Error(DAMAGED);
    return out;
}

// An .xz stream, whose blocks are LZMA2: LZMA in chunks that each start the
// reading of bits anew, and say whether what was learnt so far still counts. Its
// checksums are left unread. No more than `most` bytes are believed to come out.
export async function unxz(raw, most) {
    const fail = () => { throw new Error(DAMAGED); };
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    if (raw.length < 24 || view.getUint32(0) !== 0xfd377a58 || view.getUint16(4) !== 0x5a00) fail();
    const check = [0, 4, 4, 4, 8, 8, 8, 16, 16, 16, 32, 32, 32, 64, 64, 64][raw[7] & 15];
    let out = new Uint8Array(Math.min(most, raw.length * 8 + 65536));
    let length = 0;
    const room = (more) => {
        if (length + more > most) fail();
        if (length + more <= out.length) return;
        const grown = new Uint8Array(Math.min(most, Math.max(out.length * 2, length + more)));
        grown.set(out.subarray(0, length));
        out = grown;
    };
    let at = 12;
    let since = Date.now();
    while (at < raw.length && raw[at]) {
        // A block's header: its length, which sizes it gives, and how it is packed.
        const header = (raw[at] + 1) * 4;
        let from = at + 2;
        for (const given of [0x40, 0x80]) if (raw[at + 1] & given) while (raw[from++] & 0x80) if (from >= raw.length) fail();
        if (raw[at + 1] & 0x3f || raw[from] !== 0x21 || raw[from + 1] !== 1) fail();
        const begin = at += header;
        // What is copied never comes from before `base`.
        let base = length;
        let state = null;
        let probs = null;
        let props = null;
        for (;;) {
            const kind = raw[at++];
            if (kind === undefined) fail();
            if (!kind) break;
            if (kind < 0x80) {
                // As it is. (What was learnt goes on counting.)
                if (kind > 2 || at + 2 > raw.length) fail();
                const size = view.getUint16(at) + 1;
                at += 2;
                if (kind === 1) base = length;
                if (at + size > raw.length) fail();
                room(size);
                out.set(raw.subarray(at, at + size), length);
                [at, length] = [at + size, length + size];
                continue;
            }
            if (at + 5 > raw.length) fail();
            const size = ((kind & 31) << 16) + view.getUint16(at) + 1;
            const packed = view.getUint16(at + 2) + 1;
            at += 4;
            if (kind >= 0xe0) base = length;
            if (kind >= 0xc0) {
                const byte = raw[at++];
                if (byte >= 225) fail();
                props = [byte % 9, Math.floor(byte / 9) % 5, Math.floor(byte / 45)];
            }
            if (!props || at + packed > raw.length || raw[at] !== 0) fail();
            if (kind >= 0xa0 || !state) {
                probs = new Uint16Array(LITERAL + (0x300 << (props[0] + props[1]))).fill(1024);
                state = { kind: 0, reps: [0, 0, 0, 0] };
            }
            room(size);
            Object.assign(state, { at: at + 5, range: 0xffffffff, code: view.getUint32(at + 1), length: length - base, over: false });
            run(raw.subarray(0, at + packed), out.subarray(base, length + size), probs, state, length - base + size, props[0], (1 << props[1]) - 1, (1 << props[2]) - 1);
            if (state.length !== length - base + size) fail();
            [at, length] = [at + packed, length + size];
            if (Date.now() - since > 100) { await new Promise((resolve) => { setTimeout(resolve); }); since = Date.now(); }
        }
        at = begin + Math.ceil((at - begin) / 4) * 4 + check;
    }
    return out.slice(0, length);
}

// Decodes until `until` bytes are out, or the mark that ends the stream. All
// that it needs is in local variables, which is what makes it fast.
function run(raw, out, probs, s, until, lc, lpMask, pbMask) {
    let { at, range, code, length, kind } = s;
    let [rep0, rep1, rep2, rep3] = s.reps;
    const end = raw.length;

    const bit = (index) => {
        const p = probs[index];
        const bound = (range >>> 11) * p;
        let value;
        if ((code >>> 0) < bound) {
            range = bound;
            probs[index] = p + ((2048 - p) >> 5);
            value = 0;
        } else {
            range = (range - bound) >>> 0;
            code = (code - bound) >>> 0;
            probs[index] = p - (p >> 5);
            value = 1;
        }
        if (range < 0x1000000) {
            range = (range << 8) >>> 0;
            code = ((code << 8) | raw[at++]) >>> 0;
        }
        return value;
    };
    const tree = (from, bits) => {
        let m = 1;
        for (let k = 0; k < bits; k++) m = (m << 1) | bit(from + m);
        return m - (1 << bits);
    };
    const backwards = (from, bits) => {
        let m = 1;
        let value = 0;
        for (let k = 0; k < bits; k++) {
            const b = bit(from + m);
            m = (m << 1) | b;
            value |= b << k;
        }
        return value;
    };
    const lengthOf = (from, where) => {
        if (!bit(from)) return 2 + tree(from + 2 + (where << 3), 3);
        if (!bit(from + 1)) return 10 + tree(from + 130 + (where << 3), 3);
        return 18 + tree(from + 258, 8);
    };

    while (length < until) {
        if (at > end) throw new Error(DAMAGED);
        const where = length & pbMask;
        if (!bit((kind << 4) + where)) {
            const before = length ? out[length - 1] : 0;
            const from = LITERAL + 0x300 * (((length & lpMask) << lc) + (before >> (8 - lc)));
            let symbol = 1;
            if (kind >= 7) {
                // After a copy, what would have come next in it is a guide.
                let match = out[length - rep0 - 1];
                do {
                    const guide = (match >> 7) & 1;
                    match <<= 1;
                    const b = bit(from + ((1 + guide) << 8) + symbol);
                    symbol = (symbol << 1) | b;
                    if (guide !== b) break;
                } while (symbol < 0x100);
            }
            while (symbol < 0x100) symbol = (symbol << 1) | bit(from + symbol);
            out[length++] = symbol;
            kind = kind < 4 ? 0 : kind < 10 ? kind - 3 : kind - 6;
            continue;
        }
        let count;
        if (bit(REP + kind)) {
            if (!length) throw new Error(DAMAGED);
            if (!bit(REP0 + kind)) {
                if (!bit(REP0_LONG + (kind << 4) + where)) {
                    if (rep0 >= length) throw new Error(DAMAGED);
                    out[length] = out[length - rep0 - 1];
                    length++;
                    kind = kind < 7 ? 9 : 11;
                    continue;
                }
            } else {
                let distance;
                if (!bit(REP1 + kind)) distance = rep1;
                else {
                    if (!bit(REP2 + kind)) distance = rep2;
                    else { distance = rep3; rep3 = rep2; }
                    rep2 = rep1;
                }
                rep1 = rep0;
                rep0 = distance;
            }
            count = lengthOf(REP_LENGTH, where);
            kind = kind < 7 ? 8 : 11;
        } else {
            rep3 = rep2;
            rep2 = rep1;
            rep1 = rep0;
            count = lengthOf(LENGTH, where);
            kind = kind < 7 ? 7 : 10;
            const slot = tree(SLOTS + (Math.min(count - 2, 3) << 6), 6);
            rep0 = slot;
            if (slot >= 4) {
                const bits = (slot >> 1) - 1;
                rep0 = ((2 | (slot & 1)) << bits) >>> 0;
                if (slot < 14) rep0 += backwards(SPECIAL + rep0 - slot, bits);
                else {
                    let high = 0;
                    for (let k = bits - 4; k > 0; k--) {
                        range >>>= 1;
                        const b = (code >>> 0) >= range ? 1 : 0;
                        if (b) code = (code - range) >>> 0;
                        high = high * 2 + b;
                        if (range < 0x1000000) {
                            range = (range << 8) >>> 0;
                            code = ((code << 8) | raw[at++]) >>> 0;
                        }
                    }
                    rep0 = rep0 + high * 16 + backwards(ALIGN, 4);
                    if (rep0 === 0xffffffff) { s.over = true; break; }
                }
            }
        }
        if (rep0 >= length) throw new Error(DAMAGED);
        // (One that runs past the end is only cut where the file ends there.)
        const stop = Math.min(length + count, out.length);
        const from = length - rep0 - 1;
        if (rep0 >= count) { out.copyWithin(length, from, from + stop - length); length = stop; } else for (let k = from; length < stop;) out[length++] = out[k++];
    }
    if (at > end) throw new Error(DAMAGED);
    Object.assign(s, { at, range, code, length, kind, reps: [rep0, rep1, rep2, rep3] });
}
