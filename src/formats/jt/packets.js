// The packed lists of whole numbers that JT keeps its meshes in ("Int32
// Compressed Data Packet"). Each says which of a few ways it is packed in, and
// what didn't fit is in another inside it. Version 8 has one kind of packet, 9
// a second, and 10 that one with other field sizes.

const DAMAGED = "it's damaged: a list of numbers in it doesn't add up";
const fail = () => { throw new Error(DAMAGED); };

const DEEPEST = 32;
// How many of the last numbers a "move to front" packet remembers.
const RECENT = 16;

// Bits out of 32-bit words, the highest first.
class Bits {
    constructor(words) {
        this.words = words;
        this.next = 0;
        this.held = 0;
        this.word = 0;
    }

    // Up to 32 at a time, as a number without a sign.
    take(count) {
        if (!count) return 0;
        if (this.held >= count) {
            const out = this.word >>> (32 - count);
            this.word = count === 32 ? 0 : this.word << count;
            this.held -= count;
            return out;
        }
        if (this.next >= this.words.length) fail();
        const first = this.held;
        const head = first ? this.word >>> (32 - first) : 0;
        const rest = count - first;
        const word = this.words[this.next++];
        this.word = rest === 32 ? 0 : word << rest;
        this.held = 32 - rest;
        const tail = word >>> (32 - rest);
        return first ? ((head << rest) | tail) >>> 0 : tail;
    }

    signed(count) {
        if (!count) return 0;
        const left = 32 - count;
        return (this.take(count) << left) >> left;
    }
}

// Bits out of bytes, for the tables that lie between packets.
class ByteBits {
    constructor(cursor) { this.cursor = cursor; this.byte = 0; this.held = 0; }

    take(count) {
        if (count > 32) fail();
        let out = 0;
        for (let left = count; left > 0;) {
            if (!this.held) { this.byte = this.cursor.u8(); this.held = 8; }
            const some = Math.min(left, this.held);
            out = out * 2 ** some + ((this.byte >> (this.held - some)) & ((1 << some) - 1));
            this.held -= some;
            left -= some;
        }
        return out;
    }
}

// ---------- the ways of packing ----------

// Each number in as many bits as the last, unless it says how many more or
// fewer, by twos.
function bitLength(bits, count) {
    const out = new Int32Array(count);
    let width = 0;
    for (let k = 0; k < count; k++) {
        if (bits.take(1)) {
            const up = bits.take(1);
            do { width += up ? 2 : -2; } while (bits.take(1) === up && width >= 0 && width <= 32);
            if (width < 0 || width > 32) fail();
        }
        out[k] = bits.signed(width);
    }
    return out;
}

// All in as many bits as the largest needs, or in runs of one width each.
function bitLength2(bits, count, ten) {
    const out = new Int32Array(count);
    // (Since 10, a number on its own is in fours of bits, each with one after
    // it that says whether there are more.)
    const nibbles = () => {
        let value = 0;
        let size = 0;
        do { value |= bits.take(4) << size; size += 4; } while (bits.take(1) && size < 32);
        return (value << (32 - size)) >> (32 - size);
    };
    if (!bits.take(1)) {
        let low;
        let high;
        if (ten) [low, high] = [nibbles(), nibbles()];
        else {
            const sizes = [bits.take(6), bits.take(6)];
            if (sizes[0] > 32 || sizes[1] > 32) fail();
            [low, high] = [bits.signed(sizes[0]), bits.signed(sizes[1])];
        }
        const width = 32 - Math.clz32(high - low);
        for (let k = 0; k < count; k++) out[k] = bits.take(width) + low;
        return out;
    }
    const mean = ten ? nibbles() : bits.signed(32);
    const change = ten ? 4 : bits.take(3);
    const run = ten ? 4 : bits.take(3);
    if (!change || !run) fail();
    const least = -(1 << (change - 1));
    const most = -least - 1;
    let width = 0;
    let empty = 0;
    for (let k = 0; k < count;) {
        let by;
        do { by = bits.signed(change); width += by; } while (by === least || by === most);
        if (width < 0 || width > 32) fail();
        const end = Math.min(count, k + bits.take(run));
        if (end === k && ++empty > 64) fail();
        if (end > k) empty = 0;
        for (; k < end; k++) out[k] = bits.signed(width) + mean;
    }
    return out;
}

// The commonest numbers in the fewest bits, by a tree. Which of two equally
// common ones goes first decides the tree, so the heap is the reference's own.
function huffman(bits, count, { symbols, counts, values }, spare) {
    const nodes = symbols.map((symbol, k) => ({ count: counts[k], escape: symbol, value: values[k], sides: null }));
    const heap = [];
    const add = (node) => {
        heap.push(node);
        let i = heap.length;
        for (; i !== 1 && heap[(i >> 1) - 1].count > node.count; i >>= 1) heap[i - 1] = heap[(i >> 1) - 1];
        heap[i - 1] = node;
    };
    const top = () => {
        const first = heap[0];
        const last = heap[heap.length - 1];
        const size = heap.length - 1;
        let i = 1;
        for (let child = 2; child <= size; child *= 2) {
            if (child < size && heap[child - 1].count > heap[child].count) child++;
            if (last.count < heap[child - 1].count) break;
            heap[i - 1] = heap[child - 1];
            i = child;
        }
        heap[i - 1] = last;
        heap.pop();
        return first;
    };
    if (nodes.length < 2) fail();
    for (const node of nodes) add(node);
    while (heap.length > 1) {
        const sides = [top(), top()];
        add({ count: sides[0].count + sides[1].count, sides });
    }
    const root = heap[0];
    const out = new Int32Array(count);
    let used = 0;
    for (let k = 0; k < count; k++) {
        let node = root;
        while (node.sides) node = node.sides[bits.take(1) ? 0 : 1];
        if (node.escape && used >= spare.length) fail();
        out[k] = node.escape ? spare[used++] : node.value;
    }
    return out;
}

// All the numbers as one fraction, where the commoner ones narrow it less.
function arithmetic(bits, count, tables, spare) {
    const out = new Int32Array(count);
    let low = 0;
    let high = 0xffff;
    let code = bits.take(16);
    let which = 0;
    let used = 0;
    for (let k = 0; k < count;) {
        const { symbols, ends, values, next } = tables[which] || fail();
        const total = ends[ends.length - 1];
        const range = high - low + 1;
        if (!total || range <= 0) fail();
        const target = Math.floor(((code - low + 1) * total - 1) / range);
        // The first that ends after it.
        let at = 0;
        for (let end = ends.length - 1; at < end;) {
            const middle = (at + end) >> 1;
            if (ends[middle] > target) end = middle;
            else at = middle + 1;
        }
        if (!(ends[at] > target)) fail();
        if (!symbols[at]) out[k++] = values[at];
        else if (!which) {
            if (used >= spare.length) fail();
            out[k++] = spare[used++];
        }
        which = next[at];
        high = (low + Math.floor((range * ends[at]) / total) - 1) & 0xffff;
        low = (low + Math.floor((range * (at ? ends[at - 1] : 0)) / total)) & 0xffff;
        for (;;) {
            if (!((high ^ low) & 0x8000)) { /* Their highest bits are the same. */ } else if ((low & 0x4000) && !(high & 0x4000)) {
                // They close in on the middle from both sides.
                code ^= 0x4000;
                low &= 0x3fff;
                high |= 0x4000;
            } else break;
            low = (low << 1) & 0xffff;
            high = ((high << 1) | 1) & 0xffff;
            code = ((code << 1) | bits.take(1)) & 0xffff;
        }
    }
    return out;
}

// ---------- the packets ----------

// How often each number comes. The one that is marked stands for all that aren't
// in the table, which lie apart.
function table(bits, [countSize, symbolSize, countsSize, valueSize, nextSize, lowSize], first = null) {
    const length = bits.take(countSize);
    const sizes = [symbolSize ? bits.take(symbolSize) : 1, bits.take(countsSize), bits.take(valueSize), bits.take(nextSize)];
    const low = bits.take(lowSize) | 0;
    if (length > 1 << 20) fail();
    const own = new Map(first?.numbers.map((number, k) => [number, first.values[k]]));
    const out = { numbers: [], symbols: [], counts: [], ends: [], values: [], next: [] };
    let total = 0;
    for (let k = 0; k < length; k++) {
        const number = bits.take(sizes[0]);
        out.numbers.push(number);
        out.symbols.push(symbolSize ? number === 0 : number === 1);
        out.counts.push(bits.take(sizes[1]));
        const value = (bits.take(sizes[2]) + low) | 0;
        out.values.push(first ? own.get(number) ?? value : value);
        out.next.push(bits.take(sizes[3]));
        out.ends.push(total += out.counts[k]);
    }
    return out;
}

// Version 8's.
function first(cursor, deep = 0) {
    if (deep > DEEPEST) fail();
    const kind = cursor.u8();
    if (kind === 0) return cursor.words(cursor.count(4));
    if (kind === 5) return recent(first(cursor, deep + 1), first(cursor, deep + 1));
    if (kind > 5 || kind === 4) fail();
    const tables = [];
    let spare = [];
    if (kind > 1) {
        const count = cursor.u8();
        const bits = new ByteBits(cursor);
        for (let k = 0; k < count; k++) tables.push(k ? table(bits, [32, 6, 6, 0, 6, 0], tables[0]) : table(bits, [32, 6, 6, 6, 6, 32]));
        if (cursor.i32() > 0) spare = first(cursor, deep + 1);
    }
    cursor.i32();
    const count = cursor.many();
    if (tables.length > 1) cursor.i32();
    const bits = new Bits(cursor.words(cursor.count(4)));
    if (kind === 1) return bitLength(bits, count);
    return kind === 2 ? huffman(bits, count, tables[0] || fail(), spare) : arithmetic(bits, count, tables, spare);
}

// Version 9's and 10's.
function second(cursor, deep = 0) {
    if (deep > DEEPEST) fail();
    const count = cursor.many();
    if (!count) return new Int32Array(0);
    const ten = cursor.major >= 10;
    const kind = cursor.u8();
    if (kind === 4) {
        // The high bits of each apart from the low ones.
        const chopped = cursor.u8();
        if (!chopped) return second(cursor, deep + 1);
        const bias = cursor.i32();
        const shift = cursor.u8() - chopped;
        const high = second(cursor, deep + 1);
        const low = second(cursor, deep + 1);
        if (high.length !== count || low.length !== count || shift < 0 || shift > 31) fail();
        return high.map((value, k) => ((value << shift) | low[k]) + bias);
    }
    if (kind === 5) return recent(second(cursor, deep + 1), second(cursor, deep + 1));
    if (kind !== 0 && kind !== 1 && kind !== 3) fail();
    const size = cursor.i32();
    if (size < 0) fail();
    const words = cursor.words(Math.ceil(size / 32));
    if (kind === 0) return words;
    const bits = new Bits(words);
    if (kind === 1) return bitLength2(bits, count, ten);
    const own = table(new ByteBits(cursor), ten ? [16, 0, 6, 7, 0, 32] : [16, 6, 6, 6, 0, 32]);
    const spare = !ten || own.symbols.includes(true) ? second(cursor, deep + 1) : [];
    return arithmetic(bits, count, [own], spare);
}

// `places` says for each number which of the last few it is, or that it is the
// next of `values`.
function recent(values, places) {
    const last = [];
    let used = 0;
    return places.map((place) => {
        let value;
        if (place >= 0 && place < last.length) [value] = last.splice(place, 1);
        else {
            if (used >= values.length) fail();
            value = values[used++];
        }
        last.unshift(value);
        if (last.length > RECENT) last.pop();
        return value;
    });
}

// What each number is given as the difference from, by those before it. The
// first four are as they are.
const FROM = {
    last: (list, k) => list[k - 1],
    stride: (list, k) => 2 * list[k - 1] - list[k - 2],
    strip: (list, k) => { const by = list[k - 2] - list[k - 4]; return list[k - 2] + (by > -8 && by < 8 ? by : 2); },
};

// Reads the next packet: `from` is one of the above, or nothing.
export function numbers(cursor, from = null) {
    const list = cursor.major < 9 ? first(cursor) : second(cursor);
    if (from) for (let k = 4; k < list.length; k++) list[k] += FROM[from](list, k);
    return list;
}
