// Puts a part's body where each place in an assembly has it, for the formats
// that give a part once and say where it goes.

import { kernelShape } from '../export/kernel-shape.js';
import { copyBody, moveBody, undo } from './copies.js';
import { giveExact } from './exact.js';
import { multiply, place, rotate } from './matrices.js';

export const STILL = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export const sameNumbers = (a, b) => a === b || Boolean(a && b && a.every((v, k) => v === b[k]));

// Whether a matrix only turns and moves.
function rigid(m) {
    const column = (c) => [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]];
    const [x, y, z] = [column(0), column(1), column(2)];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    return [x, y, z].every((a) => near(dot(a, a), 1)) && near(dot(x, y), 0) && near(dot(y, z), 0) && near(dot(x, z), 0) && turnsOver(m) > 0;
}
const turnsOver = (m) => m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);

// `part.body` where `matrix` puts it. The first is the body itself and the
// others are copies of that, but for one that is scaled or mirrored, which has
// arrays of its own. `used` is a map that remembers the first of each part, and
// `shapeOf` reads the body's exact shape as numbers for kernelShape.
export function bodyAt(part, matrix, used, shapeOf) {
    const { body } = part;
    if (!rigid(matrix)) {
        const { faceSurfaces, ...rest } = body;
        // (`body` may have been moved to where it is first.)
        const from = used.get(part);
        const own = { ...rest };
        const at = from ? multiply(matrix, undo(from)) : matrix;
        own.triangles = place(body.triangles.slice(), at);
        own.edges = place(body.edges.slice(), at);
        own.normals = straight(rotate(body.normals.slice(), at));
        if (turnsOver(matrix) < 0) turnOver(own);
        return own;
    }
    const exact = async () => {
        const numbers = await shapeOf();
        return numbers && kernelShape(numbers, matrix);
    };
    const first = used.get(part);
    if (first) return giveExact(copyBody(body, multiply(matrix, undo(first))), exact);
    used.set(part, matrix);
    if (!sameNumbers(matrix, STILL)) {
        moveBody(body, matrix);
        body.faceSurfaces = body.faceSurfaces.map((surface) => surface && surfaceAt(surface, matrix));
    }
    return giveExact(body, exact);
}

function surfaceAt(surface, matrix) {
    const out = { ...surface, point: place([...surface.point], matrix) };
    for (const key of ['normal', 'axis']) if (surface[key]) out[key] = rotate([...surface[key]], matrix);
    return out;
}

function straight(normals) {
    for (let k = 0; k < normals.length; k += 3) {
        const long = Math.hypot(normals[k], normals[k + 1], normals[k + 2]) || 1;
        for (let j = 0; j < 3; j++) normals[k + j] /= long;
    }
    return normals;
}

// Turns each triangle round, so that a mirrored body still faces outwards.
function turnOver(body) {
    for (const list of [body.triangles, body.normals, ...(body.colors ? [body.colors = body.colors.slice()] : [])]) {
        for (let k = 0; k + 8 < list.length; k += 9) {
            for (let j = 3; j < 6; j++) [list[k + j], list[k + j + 3]] = [list[k + j + 3], list[k + j]];
        }
    }
}
