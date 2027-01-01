// A DWG as a design: each layer's lines, as a DXF's are, and any solids. cadmpeg
// reads the file, and cadmpeg-drawings/ puts its blocks where they go.

import { design } from '../../core/bodies.js';
import { readable } from '../../core/ink.js';
import { bodyAt } from '../../core/placing.js';
import { guessUpAxis } from '../../core/up.js';
import { cadmpegRoom } from '../../kernels/cadmpeg-room.js';

const MODULE = 'read-dwg';
// How often the page is told how far it is, in milliseconds.
const OFTEN = 50;
// No body is quite clear, or there would be nothing to see.
const FAINTEST = 0.1;
const WHITE = 0xffffff;

export async function readDwg(buffer, name, { progress, signal, remember }) {
    progress({ stage: 'reading' });
    const bytes = new Uint8Array(buffer);
    let room = null;
    const stop = () => { room?.then((one) => one.close(), () => {}); room = null; };
    // (What cadmpeg says is for whoever works on it.)
    const opened = async () => {
        const one = await cadmpegRoom(MODULE);
        try {
            return Object.assign(one, { contents: await one.drawing(bytes, 'dwg') });
        } catch (error) {
            one.close();
            throw new Error("it's damaged, or of a kind that can't be read yet", { cause: error });
        }
    };
    signal?.addEventListener('abort', stop, { once: true });
    const held = () => (room ||= opened().catch((error) => { room = null; throw error; }));
    let found;
    try {
        found = await remember(bytes, 'drawing dwg', async () => {
            const { contents, drawn, picture } = await held();
            const meshes = {};
            const wanted = [...new Set(contents.placed.map(({ k }) => k))];
            let told = 0;
            for (const [at, k] of wanted.entries()) {
                signal?.throwIfAborted();
                if (Date.now() - told > OFTEN) {
                    progress({ stage: 'meshing', name: name || '', done: at, total: wanted.length, share: at / wanted.length });
                    told = Date.now();
                }
                const { faces } = contents.bodies[k];
                meshes[k] = await drawn(k, 0, faces);
            }
            const shows = contents.layers.some(({ lines }) => lines.length) || Object.values(meshes).some(({ triangles }) => triangles.length);
            return { ...contents, meshes, picture: !shows && contents.picture ? await picture() : null };
        });
    } finally {
        stop();
    }
    signal?.throwIfAborted();

    const { layers, placed, texts, meshes, more } = found;
    const colourOf = ({ color }) => {
        const colour = color && (color[0] << 16) | (color[1] << 8) | color[2];
        // (White is how a drawing says black on paper and white on a screen.)
        return color && colour && colour !== WHITE ? readable(colour) : null;
    };
    const drawnOn = layers.filter(({ lines }) => lines.length);
    const sketches = drawnOn.map((layer) => {
        const color = colourOf(layer);
        return { name: layer.name || 'No layer', lines: layer.lines, lineStarts: Array.from(layer.lineStarts), ...(color === null ? {} : { color }) };
    });
    const used = new Map();
    const parts = new Map();
    const bodies = [];
    for (const { k, layer, matrix } of placed) {
        const { triangles, normals, faceStarts, edges, edgeStarts, faceSurfaces } = meshes[k];
        if (!triangles.length) continue;
        const { name: own, color } = found.bodies[k];
        if (!parts.has(k)) parts.set(k, { body: { triangles, normals, faceStarts, edges, edgeStarts, faceSurfaces, ...(color ? { color: color.slice(0, 3) } : {}), ...(color?.[3] < 1 ? { opacity: Math.max(FAINTEST, color[3]) } : {}) } });
        const body = bodyAt(parts.get(k), matrix, used, async () => (await held()).shape(k));
        body.name = own && !/^(3dface|polyface-mesh|polygon-mesh)$/.test(own) ? own : `${layers[layer].name || 'Body'} ${bodies.length + 1}`;
        bodies.push(body);
    }
    const lacks = texts ? [['Not drawn', `${texts} text${texts === 1 ? '' : 's'} or dimension${texts === 1 ? '' : 's'}`]] : [];
    if (!sketches.length && !bodies.length) {
        const why = texts ? "it has only text and dimensions, which this preview can't draw yet" : 'it has no lines this preview can draw';
        if (!found.picture) throw new Error(why);
        return { ...design([]), details: lacks, picture: found.picture, note: `${why[0].toUpperCase()}${why.slice(1)}. This is the picture saved in it.` };
    }
    const shapes = sketches.reduce((sum, { lineStarts }) => sum + lineStarts.length, 0);
    // (A plan can have filled shapes too, as flat as its lines.)
    const flat = [...sketches.map(({ lines }) => lines), ...bodies.map(({ triangles }) => triangles)].every((list) => list.every((value, k) => k % 3 !== 2 || Math.abs(value) < 1e-6));
    return {
        ...design([]),
        components: [{ name: null, bodies, hidden: [], sketches }],
        sketchFolder: 'Layers',
        flat,
        ...(bodies.length ? { upAxis: guessUpAxis('', bodies) } : { summary: `${shapes} shape${shapes === 1 ? '' : 's'} on ${sketches.length} layer${sketches.length === 1 ? '' : 's'}${more ? ' (first part)' : ''}` }),
        details: lacks,
        dispose: stop,
    };
}
