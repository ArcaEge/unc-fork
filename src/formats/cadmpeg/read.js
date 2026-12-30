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
// How many faces are meshed at once, and after how long others help, in
// milliseconds.
const PIECE = 8;
const SOON = 250;
// How large a file is that takes long enough to show its own mesh of itself
// until the exact one is there, in bytes.
const LARGE = 1 << 20;
// What cadmpeg-readers/ gives for a line that is no edge of the file's.
const NO_EDGE = 0xffffffff;
// No body is quite clear, or there would be nothing to see.
const FAINTEST = 0.1;
const GREY = [0.63, 0.63, 0.63];
const NOTHING = { triangles: [], edges: [], missing: [] };

export async function readWithCadmpeg(buffer, { label, formats, name = '' }, { progress = () => {}, bodies: show = null, signal, sibling = async () => null, remember = (bytes, what, make) => make() }) {
    const files = new Map();
    const desk = deskOf(sibling, label);
    const stop = () => desk.close();
    signal?.addEventListener('abort', stop, { once: true });
    const read = async (bytes, kinds, own) => {
        const file = { bytes, format: kindOf(bytes, kinds) };
        file.shape = (k) => desk.with(file, (room) => room.shape(k), true);
        file.meshes = await remember(bytes, `cadmpeg ${file.format}`, async () => {
            // (An assembly's parts would all be drawn in one place.)
            if (show && own === name && bytes.length > LARGE) await desk.glance(file, (some) => show(some, { upAxis: guessUpAxis(label, some) }));
            return desk.with(file, (room, contents) => meshAll(room, contents, { name: own, progress, signal }));
        });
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
        const parts = (await Promise.all(files.values())).filter(Boolean);
        const unread = [file, ...parts].reduce((sum, one) => sum + one.meshes.root.unread, 0);
        const lacks = `${unread} ${unread === 1 ? 'face' : 'faces'}`;
        const about = { details: [['Read as', label], ...(unread ? [['Not drawn', lacks]] : [])], references: missing };
        const shows = bodies.length || components.some((component) => component.sketches.length);
        const hidden = components.some((component) => component.hidden.length);
        if (!shows && (!hidden || (missing.length && root.picture))) {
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
            // (A part with holes in it could be taken for one made that way.)
            ...(unread ? { summary: `${lacks} not drawn` } : {}),
            ...(!shows && missing.length ? { note: `The parts it shows are in other files, which aren't here: ${listed(missing)}.` } : {}),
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
// only read again when something is exported, and only then with the `exact`
// curve of every edge, which can take several times as long as the rest.
function deskOf(sibling, label) {
    let room = null;
    let which = null;
    let held = null;
    let turn = Promise.resolve();
    const hold = async ({ bytes, format }, exact) => {
        const beside = new Map();
        for (let round = 1; ; round++) {
            const contents = await room.open(bytes, format, [...beside].filter(([, found]) => found).map(([name, found]) => ({ name, bytes: new Uint8Array(found) })), exact)
                // (What cadmpeg says is for whoever works on it.)
                .catch((error) => { throw new Error(`this ${label} file is damaged, or of a kind that can't be read yet`, { cause: error }); });
            const more = round < ROUNDS ? contents.wanted.filter((name) => !beside.has(name)) : [];
            for (const name of more) beside.set(name, await sibling(name));
            if (!more.some((name) => beside.get(name))) return contents;
        }
    };
    const ready = async ({ format }) => {
        // (A file and its parts are nearly always of one program.)
        const name = moduleFor('read', format);
        if (which !== name) {
            room?.close();
            [room, which, held] = [null, name, null];
        }
        room ||= await cadmpegRoom(name);
    };
    return {
        // Gives `show` the bodies of the mesh that a file has of itself, if it has
        // one that is there long before the rest.
        async glance(file, show) {
            // (Showing it is a help: the whole goes on without.)
            turn = turn.then(async () => {
                await ready(file);
                held = null;
                const contents = await room.glance(file.bytes, file.format);
                if (!contents) return;
                const meshes = Object.assign(await Promise.all(contents.bodies.map((_, k) => room.drawn(k))), { root: contents });
                const some = drawnOf({ meshes }).map(({ body }) => body).filter(Boolean);
                if (some.length) show(some);
            }).catch(() => {});
            await turn;
        },
        // Does `work(room, contents)` with a file open, after whatever else is
        // being done.
        with(file, work, exact = false) {
            const answer = turn.then(async () => {
                await ready(file);
                if (held?.file !== file || (exact && !held.exact)) {
                    held = null;
                    held = { file, exact, contents: await hold(file, exact) };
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

// Every mesh in a file, with what else it holds as `root`. A body is meshed a
// few faces at a time, as one can be all there is in a file, and by several
// workers side by side where it takes long.
async function meshAll(room, contents, { name, progress, signal }) {
    const { bodies, parts, up } = contents;
    // (Nothing shows what is hidden, and that can be nearly all of a file.)
    const pieces = bodies.map(({ faces, hidden }, k) => Array.from({ length: hidden ? 0 : Math.ceil(faces / PIECE) || 1 }, (_, at) => ({ k, from: at * PIECE, to: Math.min(faces, (at + 1) * PIECE), mesh: null })));
    // Told by faces, which are most of the work.
    const total = pieces.flat().reduce((sum, { from, to }) => sum + Math.max(1, to - from), 0);
    const left = pieces.flat().reverse();
    let done = 0;
    let told = 0;
    const work = async ({ drawn }) => {
        while (left.length) {
            signal?.throwIfAborted();
            const piece = left.pop();
            if (Date.now() - told > 50) {
                progress({ stage: 'meshing', name: name || '', done: piece.k, total: bodies.length, share: done / total });
                told = Date.now();
            }
            try {
                piece.mesh = await drawn(piece.k, piece.from, piece.to);
            } catch (error) {
                left.push(piece);
                throw error;
            }
            done += Math.max(1, piece.to - piece.from);
        }
    };
    // For a small file, starting others would take longer than it does. (What
    // one leaves that stops is done here.)
    const helped = [];
    const help = setTimeout(() => {
        helped.push(room.others((other) => helped.push(work(other).catch(() => {})), () => left.length > 1).catch(() => {}));
    }, SOON);
    try {
        await work(room);
        while (helped.length) await helped.pop();
        await work(room);
    } finally {
        clearTimeout(help);
    }

    // (Some faces are left out before there is anything to mesh.)
    let unread = contents.lost;
    const meshes = [];
    for (const [k, own] of pieces.entries()) {
        let mesh = own.length ? joined(own.map((piece) => piece.mesh)) : NOTHING;
        // The file's own mesh of a body is better than half of it.
        if (mesh.missing.length && bodies[k].own) {
            const saved = await room.drawn(k);
            if (saved.triangles.length) mesh = saved;
        }
        unread += mesh.missing.length;
        meshes.push(mesh);
    }
    const wanted = contents.picture && !meshes.some((mesh) => mesh.triangles.length || mesh.edges.length);
    return Object.assign(meshes, { root: { parts, bodies, up, unread, picture: wanted ? await room.picture() : null }, missing: [] });
}

// The pieces of a body's mesh as one. An edge between two of them is in both.
function joined(pieces) {
    if (pieces.length === 1) return pieces[0];
    const all = (key) => {
        const lists = pieces.map((piece) => piece[key]);
        const out = new lists[0].constructor(lists.reduce((sum, { length }) => sum + length, 0));
        let at = 0;
        for (const list of lists) { out.set(list, at); at += list.length; }
        return out;
    };
    const faceStarts = [];
    const edgeStarts = [];
    const edges = [];
    const drawn = new Set();
    let corners = 0;
    let lines = 0;
    for (const piece of pieces) {
        for (const start of piece.faceStarts) faceStarts.push(corners / 9 + start);
        corners += piece.triangles.length;
        for (const [k, start] of piece.edgeStarts.entries()) {
            const number = piece.edgeNumbers[k];
            if (number !== NO_EDGE && drawn.has(number)) continue;
            drawn.add(number);
            const line = piece.edges.subarray(start * 6, k + 1 < piece.edgeStarts.length ? piece.edgeStarts[k + 1] * 6 : undefined);
            edgeStarts.push(lines / 6);
            edges.push(line);
            lines += line.length;
        }
    }
    const mesh = { triangles: all('triangles'), normals: all('normals'), faceStarts: new Uint32Array(faceStarts), edges: new Float32Array(lines), edgeStarts: new Uint32Array(edgeStarts), colors: null };
    let at = 0;
    for (const line of edges) { mesh.edges.set(line, at); at += line.length; }
    for (const key of ['faceColors', 'faceSurfaces', 'missing']) mesh[key] = pieces.flatMap((piece) => piece[key]);
    return mesh;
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
        if (hidden) return about;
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
        if (part.files.length && !part.bodies.length && !part.children.length) {
            let other = null;
            // (Uploads often have _ for a space.)
            for (const name of part.files.flatMap((own) => (own.includes(' ') ? [own, own.replaceAll(' ', '_')] : [own]))) other ||= await partFile(name);
            if (!other) missing.add(part.files[0]);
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
