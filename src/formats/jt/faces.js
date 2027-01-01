// A mesh's faces, as the part had them: a mesh since version 9 says which
// triangles are one face's. An older one doesn't, or some have a whole part as
// one, and then they are told by its normals: where two triangles meet, they
// have the same ones along a smooth face, and each its own across an edge.

const key = (list, k) => `${list[k * 3]} ${list[k * 3 + 1]} ${list[k * 3 + 2]}`;
// How alike two directions are for a face to go on, as the cosine between them.
const SMOOTH = Math.cos((1.5 * Math.PI) / 180);
// And how alike two triangles', where that is all there is to go by.
const BENT = Math.cos((20 * Math.PI) / 180);

// The mesh with its triangles in the order of its faces, `faces` as the first
// and last triangle of each, and normals worked out if it has none.
export function grouped({ position, normal, colour, index, faces }) {
    const given = normal !== null;
    if (!given) ({ position, normal, colour, index } = flat({ position, colour, index }));
    const count = index.length / 3;
    const of = faces && new Set(faces).size > 1 ? faces : bySmoothness(position, normal, index, given ? SMOOTH : BENT);
    const order = Array.from({ length: count }, (_, k) => k);
    const number = new Map();
    for (const face of of) if (!number.has(face)) number.set(face, number.size);
    const rank = Array.from(of, (face) => number.get(face));
    order.sort((a, b) => rank[a] - rank[b] || a - b);
    const out = { position, normal, colour, index: new Array(index.length), faces: [] };
    for (const [k, t] of order.entries()) {
        for (let c = 0; c < 3; c++) out.index[k * 3 + c] = index[t * 3 + c];
        if (!k || rank[t] !== rank[order[k - 1]]) out.faces.push([k, k]);
        else out.faces[out.faces.length - 1][1] = k;
    }
    return out;
}

function bySmoothness(position, normal, index, least) {
    // Corners in one place are one point.
    const points = new Map();
    const at = Array.from(index, (corner) => {
        const place = key(position, corner);
        if (!points.has(place)) points.set(place, points.size);
        return points.get(place);
    });
    const parent = Array.from({ length: index.length / 3 }, (_, k) => k);
    const top = (k) => { while (parent[k] !== k) { parent[k] = parent[parent[k]]; k = parent[k]; } return k; };
    const alike = (a, b) => a === b || normal[a * 3] * normal[b * 3] + normal[a * 3 + 1] * normal[b * 3 + 1] + normal[a * 3 + 2] * normal[b * 3 + 2] > least;
    const sides = new Map();
    for (let t = 0; t < parent.length; t++) {
        for (let c = 0; c < 3; c++) {
            let [a, b] = [t * 3 + c, t * 3 + ((c + 1) % 3)];
            if (at[a] > at[b]) [a, b] = [b, a];
            const side = at[a] * points.size + at[b];
            const other = sides.get(side);
            if (!other) sides.set(side, [a, b, t]);
            else if (alike(index[a], index[other[0]]) && alike(index[b], index[other[1]])) parent[top(t)] = top(other[2]);
        }
    }
    return parent.map((_, k) => top(k));
}

// Each triangle's own direction, for corners that have none: no two share one.
function flat({ position, colour, index }) {
    const out = { position: new Float32Array(index.length * 3), normal: new Float32Array(index.length * 3), colour: colour && new Float32Array(index.length * 3), index: Array.from(index, (_, k) => k) };
    for (let t = 0; t < index.length; t += 3) {
        const p = [0, 1, 2].map((c) => position.subarray(index[t + c] * 3, index[t + c] * 3 + 3));
        const [u, v] = [1, 2].map((k) => [0, 1, 2].map((c) => p[k][c] - p[0][c]));
        const across = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const long = Math.hypot(...across) || 1;
        for (let c = 0; c < 3; c++) {
            out.position.set(p[c], (t + c) * 3);
            out.normal.set(across.map((one) => one / long), (t + c) * 3);
            if (colour) out.colour.set(colour.subarray(index[t + c] * 3, index[t + c] * 3 + 3), (t + c) * 3);
        }
    }
    return out;
}
