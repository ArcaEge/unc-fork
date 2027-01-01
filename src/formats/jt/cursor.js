// Reads the numbers in a JT file's segments, in the order of bytes the file
// says it is in.

const CUT = "it's damaged: a part of it is cut short";

// No list is believed to have more.
const MOST = 1 << 24;

export class Cursor {
    // `major` is the file's version: what a field looks like goes by it.
    constructor(bytes, little, major) {
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this.little = little;
        this.major = major;
        this.at = 0;
    }

    get left() { return this.bytes.length - this.at; }

    skip(count) {
        if (!(count >= 0 && count <= this.left)) throw new Error(CUT);
        this.at += count;
        return this.at - count;
    }

    take(count) {
        const from = this.skip(count);
        return this.bytes.subarray(from, from + count);
    }

    u8() { return this.bytes[this.skip(1)]; }
    u16() { return this.view.getUint16(this.skip(2), this.little); }
    i32() { return this.view.getInt32(this.skip(4), this.little); }
    u32() { return this.view.getUint32(this.skip(4), this.little); }
    f32() { return this.view.getFloat32(this.skip(4), this.little); }
    f64() { return this.view.getFloat64(this.skip(8), this.little); }

    // A place in the file, which has eight bytes since version 10.
    offset() {
        if (this.major < 10) return this.u32();
        return Number(this.view.getBigUint64(this.skip(8), this.little));
    }

    // Each kind of record has a version of its own. It took two bytes before
    // version 10 of the format, and there is none in most records of 8.
    version() { return this.major >= 10 ? this.u8() : this.u16(); }

    // A count of things that take up `size` bytes each, at the least.
    count(size) {
        const count = this.i32();
        if (count < 0 || count * size > this.left) throw new Error(CUT);
        return count;
    }

    // A count of what is packed, so that its size says nothing.
    many() {
        const count = this.i32();
        if (count < 0 || count > MOST) throw new Error(CUT);
        return count;
    }

    i32s() { return Array.from({ length: this.count(4) }, () => this.i32()); }
    f32s() { return Array.from({ length: this.count(4) }, () => this.f32()); }

    words(count) {
        if (!(count >= 0 && count * 4 <= this.left)) throw new Error(CUT);
        const out = new Int32Array(count);
        for (let k = 0; k < count; k++) out[k] = this.view.getInt32(this.at + k * 4, this.little);
        this.at += count * 4;
        return out;
    }

    // UTF-16, as long as it says.
    text() {
        const count = this.count(2);
        const from = this.skip(count * 2);
        return new TextDecoder(this.little ? 'utf-16le' : 'utf-16be').decode(this.bytes.subarray(from, this.at));
    }

    // As 32 hexadecimal digits, the way the reference writes them.
    guid() {
        const from = this.skip(16);
        const hex = (value, digits) => value.toString(16).padStart(digits, '0');
        const { view, little } = this;
        let out = hex(view.getUint32(from, little), 8) + hex(view.getUint16(from + 4, little), 4) + hex(view.getUint16(from + 6, little), 4);
        for (let k = 8; k < 16; k++) out += hex(this.bytes[from + k], 2);
        return out;
    }
}
