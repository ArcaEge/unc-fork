// Shapes OpenCascade meshed, as a design's components.

import { design } from '../../core/bodies.js';
import { guessUpAxis, nothing } from '../../core/up.js';
import { bodyFrom } from '../../kernels/shared.js';
import { FINENESS } from '../../occt/mesher.js';
import { igesDetails, stepDetails, stepText } from './details.js';
import { asWritten } from './numbers.js';
import { meshInPieces } from './pieces.js';
import { turns } from './turns.js';

const TO_CM = [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.1, 0];

// A STEP file smaller than this is meshed in one go: OpenCascade is done with
// it before there would be anything to gain.
const SMALL = 1.5 * 2 ** 20;
// OpenCascade takes about this long for a byte, in milliseconds.
const PACE = 1 / 1000;

// Says how far the opening is, from 0 to 1 and never less than before. While
// OpenCascade is at something it says nothing, so the bar is moved on a little
// at a time towards where it will be, by how long that should take.
function teller(progress, name) {
    let last = { share: 0, done: 0, total: 1 };
    let timer = null;
    const say = (share, done, total) => {
        last = { share: Math.min(1, Math.max(last.share, share)), done, total };
        progress({ stage: 'meshing', name, ...last });
    };
    const rest = () => { clearInterval(timer); timer = null; };
    return {
        // It is now at `share`, and will be at `next` after about `time`.
        at(share, done, total, next = share, time = 0) {
            rest();
            say(share, done, total);
            if (!(next > last.share) || !(time > 0)) return;
            const from = last.share;
            const began = Date.now();
            timer = setInterval(() => say(from + (next - from) * (1 - Math.exp(-(Date.now() - began) / time)), done, total), 200);
            // Nothing should be kept running for it, where that can be said.
            timer.unref?.();
        },
        rest,
    };
}

// IGES and plain BREP files go the same way, with `format` 'iges' or 'brep'.
// `start` gives the mesher.
export async function readStepFile(buffer, start, format = 'step', { name = '', progress = () => {}, bodies = null, signal, remember = (bytes, what, make) => make() } = {}) {
    const bytes = new Uint8Array(buffer);
    const tell = teller(progress, name || '');
    const details = detailsOf(bytes, format);
    const bodyOf = bodyMaker();
    const early = bodies && earlyBodies(bodies, bodyOf, programsIn(details));
    try {
        const all = await remember(bytes, format, async () => {
            const mesher = start();
            if (format === 'step' && mesher.workers && bytes.length >= SMALL) {
                const meshes = await meshInPieces(bytes, mesher, { signal, told: tell.at, deflectionOf: (size) => size * FINENESS, early });
                if (meshes) return meshes;
            }
            tell.at(0, 0, 1, 0.95, bytes.length * PACE);
            return mesher.mesh(bytes, format);
        });
        tell.rest();
        signal?.throwIfAborted();
        return await designOf(all, { format, details, bodyOf, tell, signal });
    } catch (error) {
        // Called off, whatever was going on fails for it.
        signal?.throwIfAborted();
        throw error;
    } finally {
        tell.rest();
    }
}

function detailsOf(bytes, format) {
    try {
        if (format === 'step') return stepDetails(bytes);
        if (format === 'iges') return igesDetails(bytes);
    } catch { /* the header is a nicety */ }
    return [];
}
const programsIn = (details) => details.filter(([label]) => label === 'Made with' || label === 'Exported by').map(([, value]) => value).join('\n');

// Makes the body of a mesh, the same one each time it is asked.
function bodyMaker() {
    const made = new Map();
    return (m) => {
        if (made.has(m.position)) return made.get(m.position);
        const body = bodyFrom([m], TO_CM);
        body.name = stepText(m.name);
        // A colour per face where the file gives them, else the part's own.
        const faceColours = m.faceColors.map((c) => asWritten(c || m.color));
        if (faceColours.some(Boolean) && new Set(faceColours.map(String)).size > 1) {
            body.colors = new Float32Array(body.triangles.length);
            faceColours.forEach((rgb, f) => {
                const from = body.faceStarts[f] * 9;
                const to = f + 1 < body.faceStarts.length ? body.faceStarts[f + 1] * 9 : body.colors.length;
                for (let v = from; v < to; v += 3) body.colors.set(rgb || [0.63, 0.63, 0.63], v);
            });
        } else if (faceColours[0] || m.color) {
            body.color = faceColours[0] || asWritten(m.color);
        }
        made.set(m.position, body);
        return body;
    };
}

// Hands on bodies as they get ready, with which way is up as far as they tell.
function earlyBodies(give, bodyOf, programs) {
    const so = nothing();
    return async (meshes) => {
        const some = [];
        const turn = turns();
        for (const m of meshes) {
            if (!m.index.length) continue;
            await turn();
            some.push(bodyOf(m));
        }
        if (!some.length) return;
        give(some, { upAxis: guessUpAxis(programs, some, so) });
    };
}

async function designOf(all, { format, details, bodyOf, tell, signal }) {
    const meshes = all.filter((m) => m.index.length);
    if (!meshes.length) throw new Error('it holds no shapes this preview can draw');
    const bodies = [];
    const turn = turns();
    for (const [k, m] of meshes.entries()) {
        if (await turn()) {
            tell.at(0.95 + 0.05 * (k / meshes.length), k, meshes.length);
            signal?.throwIfAborted();
        }
        const body = bodyOf(m);
        body.name ||= `Body${k + 1}`;
        bodies.push(body);
    }
    const result = { ...design(bodies), components: assemblyOf(all.root, all, meshes, bodies) };
    result.hiddenBodies = result.components.flatMap((component) => component.hidden);
    if (format === 'step') result.upAxis = guessUpAxis(programsIn(details), bodies);
    return { ...result, details };
}

// A STEP assembly as components, one for each part or sub-assembly under
// the top, named as the file names them, so the browser lists them as
// Fusion does. A single part, or a file with no tree, stays one list. Shapes
// that OpenCascade couldn't mesh are named among the hidden ones.
function assemblyOf(root, all, meshes, bodies) {
    const missing = all.missing || [];
    const lost = (list) => list.map(({ name }) => stepText(name) || 'Body');
    const flat = [{ name: null, bodies, sketches: [], hidden: lost(missing) }];
    const bodyOf = new Map(meshes.map((m, k) => [all.indexOf(m), bodies[k]]));
    const held = (node) => [...(node.meshes || []), ...(node.children || []).flatMap(held)].filter((i) => bodyOf.has(i));
    let top = root;
    while (top && !(top.meshes || []).some((i) => bodyOf.has(i)) && top.children?.length === 1) top = top.children[0];
    const parts = (top?.children || []).filter((child) => held(child).length);
    if (parts.length < 2) return flat;
    const own = (top.meshes || []).filter((i) => bodyOf.has(i)).map((i) => bodyOf.get(i));
    const within = (node, part) => node === part || (part.children || []).some((child) => within(node, child));
    const lostIn = parts.map((part) => missing.filter(({ node }) => within(node, part)));
    return [
        { name: null, bodies: own, sketches: [], hidden: lost(missing.filter((one) => !lostIn.some((list) => list.includes(one)))) },
        ...parts.map((part, k) => ({ name: stepText(part.name) || `Part${k + 1}`, bodies: held(part).map((i) => bodyOf.get(i)), sketches: [], hidden: lost(lostIn[k]) })),
    ];
}
