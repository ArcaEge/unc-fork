// 4x4 matrices as 16 numbers, column by column, as three.js keeps them.

// (Millions of points go through these two, so they make no lists.)
export function place(lines, m) {
    const [a, b, c, , d, e, f, , g, h, i, , r, s, t] = m;
    for (let k = 0; k < lines.length; k += 3) {
        const x = lines[k];
        const y = lines[k + 1];
        const z = lines[k + 2];
        lines[k] = a * x + d * y + g * z + r;
        lines[k + 1] = b * x + e * y + h * z + s;
        lines[k + 2] = c * x + f * y + i * z + t;
    }
    return lines;
}

export function rotate(vectors, m) {
    const [a, b, c, , d, e, f, , g, h, i] = m;
    for (let k = 0; k < vectors.length; k += 3) {
        const x = vectors[k];
        const y = vectors[k + 1];
        const z = vectors[k + 2];
        vectors[k] = a * x + d * y + g * z;
        vectors[k + 1] = b * x + e * y + h * z;
        vectors[k + 2] = c * x + f * y + i * z;
    }
    return vectors;
}

// a × b, both 4×4 column by column.
export function multiply(a, b) {
    const out = new Array(16).fill(0);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return out;
}
