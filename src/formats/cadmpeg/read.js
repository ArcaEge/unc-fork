// A file that cadmpeg reads, as a design: its parts, where its assembly has
// them, and the parts that lie in files of their own beside it.

import { design } from '../../core/bodies.js';
import { multiply, place } from '../../core/matrices.js';
import { extensionOf } from '../../core/names.js';
import { bodyAt, STILL } from '../../core/placing.js';
import { guessUpAxis } from '../../core/up.js';
import { moduleFor } from '../../kernels/cadmpeg-modules.js';
import { cadmpegRoom } from '../../kernels/cadmpeg-room.js';
import { cadmpeg as plugin } from './index.js';

// What a file can place in all: one made to could put assemblies in each other
// until there were more bodies than anything can hold.
const MOST = 100_000;
const DEEPEST = 100;
// How many times a file can ask for more of those beside it, and how many files
// an assembly can be made of.
const ROUNDS = 5;
const FILES = 2000;
// No body is quite clear, or there would be nothing to see.
const FAINTEST = 0.1;
const GREY = [0.63, 0.63, 0.63];

export async function readWithCadmpeg(buffer, { label, formats, name = '' }, { progress = () => {}, signal, sibling = async () => null, remember = (bytes, what, make) => make() }) {
    const files = new Map();
    const desk = deskOf(sibling, label);
    const stop = () => desk.close();
    signal?.addEventListener('abort', stop, { once: true });
    const read = async (bytes, kinds, own) => {
        const file = { bytes, format: kindOf(bytes, kinds) };
        file.shape = (k) => desk.with(file, (room) => room.shape(k));
        file.meshes = await remember(bytes, `cadmpeg ${file.format}`, () => desk.with(file, (room, contents) => meshAll(room, contents, { name: own, progress, signal })));
        return file;
    };
    // A part's file, by the name an assembly has for it.
    const partFile = (own) => {
        const key = own.toLowerCase();
        if (!files.has(key)) {
            files.set(key, (async () => {
                const kinds = plugin.formatsOf(extensionOf(own));
                if (!kinds || files.size > FILES) return null;
                const found = await sibling(own);
                if (!found) return null;
                // One that can't be read is one that isn't there.
                return read(new Uint8Array(found), kinds, own).catch((error) => { if (signal?.aborted) throw error; return null; });
            })());
        }
        return files.get(key);
    };
    try {
        files.set(name.toLowerCase(), Promise.resolve(null));
        progress({ stage: 'reading' });
        const file = await read(new Uint8Array(buffer), formats, name);
        const { root } = file.meshes;
        const { components, bodies, missing } = await assembled(file, partFile);
        signal?.throwIfAborted();
        stop();
        const about = { details: [['Read as', label], ...(root.unread ? [['Not drawn', `${root.unread} ${root.unread === 1 ? 'face' : 'faces'}`]] : [])], references: missing };
        if (!bodies.length && !components.some((component) => component.sketches.length || component.hidden.length)) {
            const why = missing.length
                ? `its parts are in other files, which aren't here: ${listed(missing)}`
                : `this preview can tell that it is ${/^([aeio]|nx)/i.test(label) ? 'an' : 'a'} ${label} file, but can't read any shapes in it yet`;
            if (!root.picture) throw new Error(why);
            return { ...design([]), ...about, picture: root.picture, note: `${why[0].toUpperCase()}${why.slice(1)}. This is the picture saved in it.` };
        }
        return {
            ...design([]),
            components,
            hiddenBodies: components.flatMap((component) => component.hidden),
            ...about,
            upAxis: root.up || guessUpAxis(label, bodies),
            dispose: stop,
        };
    } catch (error) {
        stop();
        throw error;
    }
}

const listed = (names) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));

// Which of the kinds of file that share an extension it is, with commas between
// them. Creo's all say so at the very start, and no two others share one.
function kindOf(bytes, kinds) {
    const list = kinds.split(',');
    const creo = String.fromCharCode(...bytes.subarray(0, 5)) === '#UGC:';
    return list.find((kind) => list.length === 1 || (kind === 'creo') === creo);
}

// A design's files, read by one room: it holds one at a time, and is started
// again if it has been closed since, as it is once all is drawn. The shapes are
// only read again when something is exported.
function deskOf(sibling, label) {
    let room = null;
    let which = null;
    let held = null;
    let turn = Promise.resolve();
    const hold = async ({ bytes, format }) => {
        const beside = new Map();
        for (let round = 1; ; round++) {
            const contents = await room.open(bytes, format, [...beside].filter(([, found]) => found).map(([name, found]) => ({ name, bytes: new Uint8Array(found) })))
                // (What cadmpeg says is for whoever works on it.)
                .catch((error) => { throw new Error(`this ${label} file is damaged, or of a kind that can't be read yet`, { cause: error }); });
            const more = round < ROUNDS ? contents.wanted.filter((name) => !beside.has(name)) : [];
            for (const name of more) beside.set(name, await sibling(name));
            if (!more.some((name) => beside.get(name))) return contents;
        }
    };
    return {
        // Does `work(room, contents)` with a file open, after whatever else is
        // being done.
        with(file, work) {
            const answer = turn.then(async () => {
                // (A file and its parts are nearly always of one program.)
                const name = moduleFor('read', file.format);
                if (which !== name) {
                    room?.close();
                    [room, which, held] = [null, name, null];
                }
                room ||= await cadmpegRoom(name);
                if (held?.file !== file) {
                    held = null;
                    held = { file, contents: await hold(file) };
                }
                return work(room, held.contents);
            });
            turn = answer.catch(() => {});
            return answer;
        },
        close() {
            room?.close();
            room = null;
            held = null;
        },
    };
}

// Every mesh in a file, with what else it holds as `root`.
async function meshAll({ drawn, picture }, contents, { name, progress, signal }) {
    const { bodies, parts, up } = contents;
    // Told by faces, which are most of the work.
    const total = bodies.reduce((sum, { faces }) => sum + faces + 1, 0);
    let done = 0;
    let told = 0;
    let unread = 0;
    const meshes = [];
    for (let k = 0; k < bodies.length; k++) {
        signal?.throwIfAborted();
        if (!k || Date.now() - told > 50) {
            progress({ stage: 'meshing', name: name || '', done: k, total: bodies.length, share: done / total });
            told = Date.now();
        }
        meshes.push(await drawn(k));
        unread += meshes[k].missing.length;
        done += bodies[k].faces + 1;
    }
    const wanted = contents.picture && !meshes.some((mesh) => mesh.triangles.length || mesh.edges.length);
    return Object.assign(meshes, { root: { parts, bodies, up, unread, picture: wanted ? await picture() : null }, missing: [] });
}

const clean = (name) => (name || '').replace(/[\0-\x1f\x7f]+/g, ' ').trim();
// An instance's, less which one of the part it is (Rod:3 in Inventor): a page
// numbers them itself.
const instanceName = (name) => clean(name).replace(/(?<=\S)(:\d+| <\d+>)$/, '');
const same = (a, b) => a === b || Boolean(a && b && a.every((v, k) => v === b[k]));

// What there is to draw of each of a file's meshes: { name, body } or, for one
// that is only edges, { name, sketch }, or neither.
function drawnOf(file) {
    return file.drawn ||= file.meshes.map((mesh, k) => {
        const { name, color, hidden } = file.meshes.root.bodies[k];
        const { triangles, normals, faceStarts, edges, edgeStarts, faceSurfaces, faceColors, colors } = mesh;
        const about = { k, file, name: clean(name), hidden, body: null, sketch: null };
        if (!triangles.length) {
            if (edges.length) about.sketch = { lines: edges, lineStarts: edgeStarts };
            return about;
        }
        const body = { name: about.name, triangles, normals, faceStarts, edges, edgeStarts, faceSurfaces };
        const own = color?.slice(0, 3) || null;
        const first = faceColors[0] || own;
        if (colors) body.colors = colors;
        else if (!faceColors.every((one) => same(one || own, first))) {
            body.colors = new Float32Array(triangles.length);
            faceColors.forEach((one, f) => {
                const end = f + 1 < faceStarts.length ? faceStarts[f + 1] * 9 : triangles.length;
                for (let v = faceStarts[f] * 9; v < end; v += 3) body.colors.set(one || own || GREY, v);
            });
        } else if (first) body.color = first;
        if (color && color[3] < 1) body.opacity = Math.max(FAINTEST, color[3]);
        about.body = body;
        return about;
    });
}

// The design's components: the whole of it, and one for each part or assembly
// placed in it. `partFile(name)` reads another file, or gives null.
async function assembled(file, partFile) {
    const root = { name: null, bodies: [], sketches: [], hidden: [] };
    const components = [root];
    const bodies = [];
    const used = new Map();
    const missing = new Set();
    let unnamed = 0;
    const fill = async (from, part, matrix, component, deep) => {
        if (deep > DEEPEST) throw new Error('it places more parts than this preview can draw');
        const drawn = drawnOf(from);
        for (const k of part.bodies) {
            const one = drawn[k];
            const name = one.name || (part.bodies.length === 1 && component.name) || `Body${++unnamed}`;
            if (one.hidden) component.hidden.push(name);
            else if (one.sketch) component.sketches.push({ name, lines: place(one.sketch.lines.slice(), matrix), lineStarts: one.sketch.lineStarts });
            else if (one.body) {
                const body = bodyAt(one, matrix, used, () => from.shape(one.k));
                body.name = name;
                component.bodies.push(body);
                bodies.push(body);
            }
        }
        if (part.file && !part.bodies.length && !part.children.length) {
            const other = await partFile(part.file);
            if (!other) missing.add(part.file);
            else await fill(other, other.meshes.root.parts[0], matrix, component, deep + 1);
            return;
        }
        for (const child of part.children) {
            if (components.length >= MOST) throw new Error('it places more parts than this preview can draw');
            const of = from.meshes.root.parts[child.of];
            const name = instanceName(child.name) || clean(of.name) || `Part${components.length}`;
            if (child.hidden) { component.hidden.push(name); continue; }
            const made = { name, bodies: [], sketches: [], hidden: [], parent: components.indexOf(component) };
            components.push(made);
            await fill(from, of, child.matrix ? multiply(matrix, child.matrix) : matrix, made, deep + 1);
        }
    };
    await fill(file, file.meshes.root.parts[0], STILL, root, 0);
    // Parts that nothing places are there all the same.
    const { parts } = file.meshes.root;
    const placed = new Set(parts.flatMap((part) => part.children.map((child) => child.of)));
    for (const [k, part] of parts.entries()) {
        if (!k || placed.has(k) || !(part.bodies.length || part.children.length)) continue;
        const made = { name: clean(part.name) || `Part${components.length}`, bodies: [], sketches: [], hidden: [], parent: 0 };
        components.push(made);
        await fill(file, part, STILL, made, 1);
    }
    // One part needs no component of its own.
    if (components.length === 2 && !root.bodies.length && !root.sketches.length) {
        const [only] = components.splice(1);
        for (const key of ['bodies', 'sketches', 'hidden']) root[key].push(...only[key]);
    }
    return { components, bodies, missing: [...missing] };
}
