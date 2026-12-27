// A WebAssembly module without its custom sections: the names of its functions,
// which take a third of its size, and what made it. (They are left in what Cargo
// builds, to see what makes a module large.)
export function stripped(bytes) {
    const kept = [bytes.subarray(0, 8)];
    for (let at = 8; at < bytes.length;) {
        const from = at;
        const id = bytes[at++];
        let size = 0;
        for (let shift = 0, byte = 128; byte & 128; shift += 7) { byte = bytes[at++]; size += (byte & 127) * 2 ** shift; }
        at += size;
        if (id !== 0) kept.push(bytes.subarray(from, at));
    }
    return Buffer.concat(kept);
}
