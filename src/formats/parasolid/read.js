// A Parasolid file as a design: its bodies, and where its assembly has them.

import { design } from '../../core/bodies.js';
import { copyBody, moveBody, undo } from '../../core/copies.js';
import { giveExact } from '../../core/exact.js';
import { multiply, place, rotate } from '../../core/matrices.js';
import { guessUpAxis } from '../../core/up.js';
import { kernelShape } from '../../export/kernel-shape.js';
import { detailsOf, readHeader } from './header.js';
import { openShapes } from './shapes.js';

const STILL = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
// What a file can place in all: one made to could put assemblies in each other
// until there were more bodies than anything can hold.
const MOST = 100_000;
const DEEPEST = 100;
// No body is quite clear, or there would be nothing to see.
const FAINTEST = 0.1;

export async function readParasolid(buffer, { name = '', progress = () => {}, signal, remember = (bytes, what, make) => make() } = {}) {
    const bytes = new Uint8Array(buffer);
    progress({ stage: 'reading' });
    const header = readHeader(bytes);
    const open = () => openShapes(header.transmit, header.schema);
    const meshes = await remember(bytes, 'parasolid', async () => {
        const shapes = await open();
        try {
            return await meshAll(shapes, { name, progress, signal });
        } finally {
            shapes.close();
        }
    });
    signal?.throwIfAborted();
    const details = detailsOf(header);
    const program = details.find(([label]) => label === 'Made with')?.[1] || '';

    // The shapes are only read again when something is exported.
    let again = null;
    const shapeOf = async (k) => {
        const shapes = await (again ||= open().catch((error) => { again = null; throw error; }));
        return shapes.shape(k);
    };
    const { components, bodies } = assembled(meshes.root, bodiesOf(meshes, meshes.root), shapeOf);
    if (!bodies.length && !components.some((component) => component.sketches.length)) throw new Error(meshes.root.faceted ? 'its shapes are meshes inside Parasolid, which this preview can\'t read' : 'it holds no shapes this preview can draw');
    const hiddenBodies = components.flatMap((component) => component.hidden);
    return {
        ...design([]), components, hiddenBodies, details, upAxis: guessUpAxis(program, bodies),
        dispose() { again?.then((shapes) => shapes.close(), () => {}); again = null; },
    };
}

// Every body's mesh, with what else the file holds as `root`.
async function meshAll(shapes, { name, progress, signal }) {
    const { contents } = shapes;
    // Told by faces, which are most of the work.
    const total = contents.bodies.reduce((sum, { faces }) => sum + faces + 1, 0);
    let done = 0;
    let told = 0;
    const meshes = [];
    for (let k = 0; k < contents.bodies.length; k++) {
        signal?.throwIfAborted();
        if (!k || Date.now() - told > 50) {
            progress({ stage: 'meshing', name: name || '', done: k, total: contents.bodies.length, share: done / total });
            told = Date.now();
        }
        meshes.push(await shapes.body(k));
        done += contents.bodies[k].faces + 1;
    }
    return Object.assign(meshes, { root: contents, missing: [] });
}

const clean = (name) => (name || '').replace(/[\0-\x1f\x7f]+/g, ' ').trim();
// An instance's, less which one of the part it is (Rod:3 in Inventor, Rod <3> in
// Onshape): a page numbers them itself.
const instanceName = (name) => clean(name).replace(/(?<=\S)(:\d+| <\d+>)$/, '');
const same = (a, b) => a === b || Boolean(a && b && a.every((v, k) => v === b[k]));

// What there is to draw of each body, by its node: { name, body } or, for one
// that is only edges, { name, sketch }, or neither.
function bodiesOf(meshes, { bodies }) {
    return new Map(bodies.map(({ node, name, density, clear }, k) => {
        const { triangles, normals, faceStarts, edges, edgeStarts, faceSurfaces, faceColors } = meshes[k];
        const about = { k, name: clean(name), body: null, sketch: null };
        if (!triangles.length) {
            if (edges.length) about.sketch = { lines: edges, lineStarts: edgeStarts };
            return [node, about];
        }
        const body = { name: about.name, triangles, normals, faceStarts, edges, edgeStarts, faceSurfaces };
        const first = faceColors[0];
        if (!faceColors.every((color) => same(color, first))) {
            body.colors = new Float32Array(triangles.length);
            faceColors.forEach((color, f) => {
                const end = f + 1 < faceStarts.length ? faceStarts[f + 1] * 9 : triangles.length;
                for (let v = faceStarts[f] * 9; v < end; v += 3) body.colors.set(color || [0.63, 0.63, 0.63], v);
            });
        } else if (first) body.color = first;
        if (clear > 0) body.opacity = Math.max(FAINTEST, 1 - clear);
        if (density) body.density = density / 1000;
        about.body = body;
        return [node, about];
    }));
}

// The design's components: the root, with the bodies that no assembly places,
// and one for each part or assembly placed in another. `shapeOf(k)` reads a
// body's exact shape.
function assembled({ assemblies, instances }, parts, shapeOf) {
    const within = new Map(assemblies.map(({ node }) => [node, []]));
    for (const instance of instances) within.get(instance.inside)?.push(instance);
    const names = new Map(assemblies.map(({ node, name }) => [node, clean(name)]));
    const placed = new Set(instances.filter(({ inside }) => within.has(inside)).map(({ of }) => of));

    const root = { name: null, bodies: [], sketches: [], hidden: [] };
    const components = [root];
    const bodies = [];
    const used = new Map();
    let unnamed = 0;
    const put = (part, matrix, component) => {
        const name = part.name || component.name || `Body${++unnamed}`;
        if (part.sketch) {
            component.sketches.push({ name, lines: place(part.sketch.lines.slice(), matrix), lineStarts: part.sketch.lineStarts });
        } else if (part.body) {
            const body = bodyAt(part, matrix, used, shapeOf);
            body.name = name;
            component.bodies.push(body);
            bodies.push(body);
        } else component.hidden.push(name);
    };
    const fill = (node, matrix, component, deep) => {
        for (const instance of within.get(node)) {
            if (components.length >= MOST || deep > DEEPEST) throw new Error('it places more parts than this preview can draw');
            const part = parts.get(instance.of);
            if (!part && !within.has(instance.of)) continue;
            const at = multiply(matrix, inCentimetres(instance.matrix));
            const name = instanceName(instance.name) || (part ? part.name : names.get(instance.of)) || `Part${components.length}`;
            const child = { name, bodies: [], sketches: [], hidden: [], parent: components.indexOf(component) };
            components.push(child);
            if (part) put(part, at, child); else fill(instance.of, at, child, deep + 1);
        }
    };
    for (const [node, part] of parts) if (!placed.has(node)) put(part, STILL, root);
    let tops = assemblies.filter(({ node }) => !placed.has(node)).map(({ node }) => node);
    let matrix = STILL;
    // An assembly of nothing but another is that one.
    while (tops.length === 1 && within.get(tops[0]).length === 1 && within.has(within.get(tops[0])[0].of)) {
        const [only] = within.get(tops[0]);
        matrix = multiply(matrix, inCentimetres(only.matrix));
        tops = [only.of];
        if (++unnamed > DEEPEST) break;
    }
    unnamed = 0;
    // Several at the top are a component each.
    if (tops.length === 1) fill(tops[0], matrix, root, 0);
    else for (const node of tops) {
        const child = { name: names.get(node) || `Assembly${components.length}`, bodies: [], sketches: [], hidden: [], parent: 0 };
        components.push(child);
        fill(node, STILL, child, 0);
    }
    // One part needs no component of its own.
    if (components.length === 2) {
        const [only] = components.splice(1);
        for (const key of ['bodies', 'sketches', 'hidden']) root[key].push(...only[key]);
    }
    return { components, bodies };
}

const inCentimetres = (m) => m.map((v, k) => (k >= 12 && k < 15 ? v * 100 : v));

// Whether a matrix only turns and moves.
function rigid(m) {
    const column = (c) => [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]];
    const [x, y, z] = [column(0), column(1), column(2)];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    return [x, y, z].every((a) => near(dot(a, a), 1)) && near(dot(x, y), 0) && near(dot(y, z), 0) && near(dot(x, z), 0) && turnsOver(m) > 0;
}
const turnsOver = (m) => m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);

// A part's body where `matrix` puts it. The first is the body itself and the
// others are copies of that, but for one that is scaled or mirrored, which has
// arrays of its own.
function bodyAt(part, matrix, used, shapeOf) {
    const { body, k } = part;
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
        const numbers = await shapeOf(k);
        return numbers && kernelShape(numbers, matrix);
    };
    const first = used.get(part);
    if (first) return giveExact(copyBody(body, multiply(matrix, undo(first))), exact);
    used.set(part, matrix);
    if (!same(matrix, STILL)) {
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
