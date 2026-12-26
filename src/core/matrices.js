// 4x4 matrices as 16 numbers, column by column, as three.js keeps them.

export function place(lines, m) {
    for (let k = 0; k < lines.length; k += 3) {
        const [x, y, z] = [lines[k], lines[k + 1], lines[k + 2]];
        lines[k] = m[0] * x + m[4] * y + m[8] * z + m[12];
        lines[k + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        lines[k + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    return lines;
}

export function rotate(vectors, m) {
    for (let k = 0; k < vectors.length; k += 3) {
        const [x, y, z] = [vectors[k], vectors[k + 1], vectors[k + 2]];
        vectors[k] = m[0] * x + m[4] * y + m[8] * z;
        vectors[k + 1] = m[1] * x + m[5] * y + m[9] * z;
        vectors[k + 2] = m[2] * x + m[6] * y + m[10] * z;
    }
    return vectors;
}

// a × b, both 4×4 column by column.
export function multiply(a, b) {
    const out = new Array(16).fill(0);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return out;
}
