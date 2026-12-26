// Bodies that are the same as another but for where they are. An assembly can
// have one screw a hundred times, with thousands of triangles each, so a copy
// has no arrays of its own: `copy` says which body it is of and where, for a
// viewer to draw that one again, and its arrays are worked out for whoever
// reads them, and let go of after.

import { multiply, place, rotate } from './matrices.js';

const ARRAYS = { triangles: place, normals: rotate, edges: place };
const STILL = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// Where each body has been moved to since it was made; a copy's is from where
// the one it is of was made.
const moved = new WeakMap();
const at = (body) => moved.get(body) || STILL;

// The matrix that undoes a rotation and a move.
export function undo(m) {
    const back = (x, y, z) => [0, 4, 8].map((c) => -(m[c] * x + m[c + 1] * y + m[c + 2] * z));
    return [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, ...back(m[12], m[13], m[14]), 1];
}

// Another of a body, where it is, or put where `matrix` says.
export function copyBody(body, matrix = null) {
    const of = body.copy?.of || body;
    const copy = {};
    for (const key of Object.keys(body)) if (!(key in ARRAYS) && key !== 'copy') copy[key] = body[key];
    // Those are where the body was made.
    delete copy.faceSurfaces;
    moved.set(copy, matrix ? multiply(matrix, at(body)) : at(body));
    const where = () => multiply(at(copy), undo(at(of)));
    Object.defineProperty(copy, 'copy', { enumerable: true, get: () => ({ of, matrix: where() }) });
    for (const [name, put] of Object.entries(ARRAYS)) {
        let last = null;
        Object.defineProperty(copy, name, {
            enumerable: true,
            get() {
                if (!of[name]) return of[name];
                const matrix = where();
                let array = last?.at.every((v, k) => v === matrix[k]) ? last.array.deref() : null;
                if (!array) {
                    array = put(of[name].slice(), matrix);
                    last = { at: matrix, array: new WeakRef(array) };
                }
                return array;
            },
        });
    }
    return copy;
}

// Moves a body, and gives whether it was a copy.
export function moveBody(body, matrix) {
    moved.set(body, multiply(matrix, at(body)));
    if (body.copy) return true;
    place(body.triangles, matrix);
    if (body.normals) rotate(body.normals, matrix);
    if (body.edges) place(body.edges, matrix);
    return false;
}
