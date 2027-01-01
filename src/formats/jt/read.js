// A JT file's parts, where its assemblies have them.

import { design } from '../../core/bodies.js';
import { multiply } from '../../core/matrices.js';
import { fileNameOf } from '../../core/names.js';
import { turn } from '../../core/pace.js';
import { bodyAt, sameNumbers, STILL } from '../../core/placing.js';
import { guessUpAxis } from '../../core/up.js';
import { bodyFrom } from '../../kernels/shared.js';
import { grouped } from './faces.js';
import { elementsOf, fileOf } from './segments.js';
import { sceneIn } from './scene.js';
import { shapeIn } from './shape.js';

// What a file can place in all, and how deep, as for any assembly.
const MOST = 100_000;
const DEEPEST = 100;
const FILES = 2000;
// How long the page is kept busy before it gets a turn, in milliseconds.
const BUSY = 100;
const GREY = [0.63, 0.63, 0.63];
// Nothing is quite clear, or there would be nothing to see.
const FAINTEST = 0.1;
const TO_CM = {
    micrometers: 1e-4, millimeters: 0.1, centimeters: 1, decimeters: 10, meters: 100, kilometers: 1e5,
    mils: 0.00254, inches: 2.54, feet: 30.48, yards: 91.44, miles: 160934.4,
};
// What an assembly's tree is made of, for whoever looks at it. Others are only
// there to hold what is below them.
const COMPONENT = new Set(['part', 'assembly', 'instance', 'partition']);
const SHAPE = 'JT_LLPROP_SHAPEIMPL';
const EXACT = 'JT_LLPROP_XTBREP';
const isShape = (type) => type >= 6 && type <= 16;

export async function readJt(bytes, name, { progress, signal, sibling, read }) {
    progress({ stage: 'reading' });
    const files = new Map();
    // A file of the design, by the name that another has for it.
    const fileFor = (own, given = null) => {
        const key = own.toLowerCase();
        if (!files.has(key)) {
            files.set(key, (async () => {
                const found = given || (files.size < FILES && await sibling(own));
                if (!found) return null;
                const file = fileOf(given || new Uint8Array(found));
                const tree = await file.open(file.root);
                if (!tree) throw new Error("it's damaged: the list of its parts is missing");
                return { ...file, ...sceneIn(tree), shapes: new Map() };
            })());
            if (!given) files.set(key, files.get(key).catch(() => null));
        }
        return files.get(key);
    };
    const main = await fileFor(fileNameOf(name || ''), bytes);
    signal?.throwIfAborted();

    const total = [...main.nodes.values()].filter(({ kind }) => kind === 'shape').length;
    const counts = { done: 0, unread: 0 };
    let since = Date.now();
    // A shape's mesh, or null. What is wrong with one is no trouble to the rest.
    const meshOf = (file, node) => {
        const late = node.late.find(({ key, type }) => key === SHAPE || isShape(type));
        if (!late) return null;
        if (!file.shapes.has(late.segment)) {
            file.shapes.set(late.segment, (async () => {
                if (Date.now() - since > BUSY) {
                    progress({ stage: 'meshing', name: '', done: counts.done, total: Math.max(total, counts.done), share: counts.done / Math.max(total, counts.done, 1) });
                    await turn();
                    signal?.throwIfAborted();
                    since = Date.now();
                }
                counts.done++;
                let mesh = null;
                try {
                    const segment = await file.open(late.segment);
                    mesh = segment && await shapeIn(segment);
                } catch { /* */ }
                if (!mesh) counts.unread++;
                return mesh;
            })());
        }
        return file.shapes.get(late.segment);
    };

    // The bodies of a part that has its exact shape and no mesh, in cm: what is
    // in its segment is a Parasolid file after a few numbers.
    const exactOf = async (file, node) => {
        const late = node.late.find(({ key, type }) => key === EXACT || type === 17);
        if (!late) return [];
        try {
            const [{ body }] = elementsOf(await file.open(late.segment));
            const own = body.bytes.subarray(body.at);
            const from = own.findIndex((byte, k) => k < 64 && byte === 0x50 && own[k + 1] === 0x53 && !own[k + 2] && !own[k + 3]);
            const inside = await read('parasolid', { buffer: own.slice(from).buffer, name: `${node.name || 'part'}.x_b` });
            return inside.components.flatMap(({ bodies }) => bodies);
        } catch {
            signal?.throwIfAborted();
            counts.unread++;
            return [];
        }
    };

    // What is at a node and below it, up to the next component: its shapes, each
    // with where it is and its colour, and those components.
    const contents = async (file, top, colour) => {
        const shapes = [];
        const children = [];
        const look = async (id, above, deep) => {
            const node = file.nodes.get(id);
            if (!node || node.hidden) return;
            if (deep > DEEPEST) throw new Error('it places more parts than this preview can draw');
            const at = id === top ? above : inherited(file, node, above);
            if (id !== top && COMPONENT.has(node.kind)) { children.push({ node, ...at }); return; }
            if (node.kind === 'shape') {
                const mesh = await meshOf(file, node);
                if (mesh) shapes.push({ mesh, name: node.name, ...at });
                return;
            }
            // (Of one thing drawn more and more coarsely, the finest is first.)
            const below = node.kind === 'levels' ? node.children.slice(0, 1) : node.children;
            for (const child of below) await look(child, at, deep + 1);
        };
        await look(top, { matrix: STILL, colour }, 0);
        return { shapes, children };
    };

    const components = [{ name: null, bodies: [], sketches: [], hidden: [] }];
    const missing = new Set();
    let unnamed = 0;
    const known = new Map();
    const used = new Map();
    const keyOf = new Map();
    const numberOf = (thing) => { if (!keyOf.has(thing)) keyOf.set(thing, keyOf.size); return keyOf.get(thing); };
    // `matrix` puts what is in the component in the whole, in cm.
    const fill = async (file, node, { matrix, colour }, component, deep) => {
        if (deep > DEEPEST) throw new Error('it places more parts than this preview can draw');
        const key = `${numberOf(file)} ${node.id} ${colour?.value.join() ?? ''} ${colour?.final ?? ''}`;
        if (!known.has(key)) {
            const found = await contents(file, node.id, colour);
            const { body, sketch } = joined(found.shapes, scaleOf(file, node));
            const bodies = body || sketch || node.kind !== 'part' ? [body] : await exactOf(file, node);
            known.set(key, { parts: bodies.filter(Boolean).map((one) => ({ body: one })), sketch, children: found.children });
        }
        const { parts, sketch, children } = known.get(key);
        for (const part of parts) {
            const body = bodyAt(part, matrix, used, async () => null);
            body.name = component.name || node.name || `Body${components.length}`;
            component.bodies.push(body);
        }
        if (sketch) component.sketches.push({ name: component.name || node.name || 'Lines', lines: movedLines(sketch.lines, matrix), lineStarts: sketch.lineStarts });
        // A file of its own is named where it goes, with nothing below it.
        if (node.kind === 'partition' && !children.length && !parts.length && !sketch && node.file && deep) {
            const own = fileNameOf(node.file.replaceAll('\\', '/'));
            const other = await fileFor(own);
            if (!other) { missing.add(own); return; }
            await fill(other, other.nodes.get(other.root), { matrix, colour }, component, deep + 1);
            return;
        }
        for (const child of children) {
            // An instance is only where a part is put, and has its name.
            let { node: of, matrix: where, colour: own } = child;
            let called = of.name;
            for (let k = 0; of?.kind === 'instance' && k < DEEPEST; k++) {
                of = file.nodes.get(of.children[0]);
                if (!of || of.hidden) break;
                const at = inherited(file, of, { matrix: where, colour: own });
                [where, own] = [at.matrix, at.colour];
                called ||= of.name;
            }
            if (!of || of.hidden || of.kind === 'instance') continue;
            if (components.length >= MOST) throw new Error('it places more parts than this preview can draw');
            const made = { name: called || `Part${++unnamed}`, bodies: [], sketches: [], hidden: [], parent: components.indexOf(component) };
            components.push(made);
            await fill(file, of, { matrix: multiply(matrix, inCm(where, scaleOf(file, node))), colour: own }, made, deep + 1);
        }
    };
    const root = main.nodes.get(main.root);
    if (root) {
        const at = inherited(main, root, { matrix: STILL, colour: null });
        await fill(main, root, { matrix: inCm(at.matrix, scaleOf(main, root)), colour: at.colour }, components[0], 0);
    }
    // The whole is often one part, or an assembly with the file's name.
    while (components.length > 1 && !components[0].bodies.length && !components[0].sketches.length && components.filter(({ parent }) => parent === 0).length === 1) {
        const [, only] = components;
        components.splice(1, 1);
        for (const one of components) if (one.parent > 0) one.parent--;
        Object.assign(components[0], { bodies: only.bodies, sketches: only.sketches });
        for (const body of only.bodies) body.name ||= only.name;
    }
    const bodies = components.flatMap((component) => component.bodies);
    if (!bodies.length && !components.some(({ sketches }) => sketches.length)) {
        if (missing.size) throw new Error(`its parts are in other files, which aren't here: ${[...missing].slice(0, 3).join(', ')}`);
        throw new Error(counts.unread ? 'its shapes are packed in a way that can\'t be read yet' : 'it holds no shapes this preview can draw');
    }
    const lacks = `${counts.unread} ${counts.unread === 1 ? 'shape' : 'shapes'}`;
    return {
        ...design([]), components, references: [...missing], upAxis: guessUpAxis('', bodies),
        details: counts.unread ? [['Not drawn', lacks]] : [],
        ...(counts.unread ? { summary: `${lacks} not drawn` } : {}),
    };
}

// How many cm the unit is that a node's numbers are in: its own, or the whole
// file's.
const scaleOf = (file, node) => TO_CM[node.units || (file.units ??= [...file.nodes.values()].find(({ units }) => units)?.units || '')] ?? 0.1;
const inCm = (matrix, scale) => matrix.map((value, k) => (k > 11 && k < 15 ? value * scale : value));

// Where something is and its colour, with what its own node says of that.
function inherited(file, node, { matrix, colour }) {
    for (const id of node.attributes) {
        const one = file.attributes.get(id);
        if (!one || one.ignored) continue;
        if (one.matrix) matrix = multiply(matrix, one.matrix);
        else if (!colour?.final || one.force) colour = { value: one.colour, final: one.final };
    }
    return { matrix, colour };
}

// A part's shapes as one body, and its lines as one sketch.
function joined(shapes, scale) {
    const meshes = [];
    const colours = [];
    const lines = [];
    const lineStarts = [];
    for (const { mesh, matrix, colour } of shapes) {
        if (mesh.lines) {
            for (const start of mesh.lineStarts) lineStarts.push(start + lines.length / 6);
            for (const value of movedLines(mesh.lines, matrix)) lines.push(value * scale);
            continue;
        }
        const own = grouped(mesh);
        if (!own.index.length) continue;
        meshes.push({ ...own, position: placed(own.position, matrix, scale), normal: turned(own.normal, matrix) });
        colours.push({ own: colour?.value, at: own.colour, index: own.index });
    }
    const sketch = lines.length ? { lines: Float32Array.from(lines), lineStarts } : null;
    if (!meshes.length) return { body: null, sketch };
    const body = { ...bodyFrom(meshes, null), faceSurfaces: [] };
    const first = colours[0].own;
    if (colours.every(({ own, at }) => !at && sameNumbers(own, first))) {
        if (first) body.color = first.slice(0, 3);
    } else {
        body.colors = new Float32Array(body.triangles.length);
        let to = 0;
        for (const { own, at, index } of colours) for (const corner of index) for (let c = 0; c < 3; c++) body.colors[to++] = at ? at[corner * 3 + c] : (own || GREY)[c];
    }
    if (first?.[3] < 1 && colours.every(({ own }) => own?.[3] === first[3])) body.opacity = Math.max(FAINTEST, first[3]);
    return { body, sketch };
}

function movedLines(lines, matrix) { return placed(lines, matrix, 1); }

function placed(list, m, scale) {
    const out = new Float32Array(list.length);
    for (let k = 0; k + 2 < list.length; k += 3) {
        for (let c = 0; c < 3; c++) out[k + c] = (m[c] * list[k] + m[c + 4] * list[k + 1] + m[c + 8] * list[k + 2] + m[c + 12]) * scale;
    }
    return out;
}

// (Some writers have them in a unit of their own, far longer than one.)
function turned(list, m) {
    const out = new Float32Array(list.length);
    for (let k = 0; k + 2 < list.length; k += 3) {
        const own = [0, 1, 2].map((c) => m[c] * list[k] + m[c + 4] * list[k + 1] + m[c + 8] * list[k + 2]);
        const long = Math.hypot(...own) || 1;
        for (let c = 0; c < 3; c++) out[k + c] = own[c] / long;
    }
    return out;
}
