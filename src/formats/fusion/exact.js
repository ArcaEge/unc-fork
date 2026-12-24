// The bodies' exact shapes, for hidden bodies (which have no display mesh)
// and for telling measuring what each face is.

import { unzipEntry } from '../../core/zip.js';
import { ready } from '../../kernels/module.js';
import { lookAtBrep, readBrepBodies } from './brep.js';
import { nameOf, surfaceArea } from './names.js';

// The bodies' exact geometry, or null. Skipped for a very big file, which
// would hold the preview up.
export async function readBreps(entries) {
    const entry = [...entries.entries()].find(([name]) => /Breps\.BlobParts\/[^/]+\.smbh$/.test(name))?.[1];
    if (!entry || entry.size > 6 * 1048576) return null;
    try { return await meshBrep(await unzipEntry(entry)); } catch { return null; }
}

// The bodies in a B-rep file. In a worker where the browser has them, so the
// page doesn't stall while the faces are worked out (a second on a big design).
export async function meshBrep(bytes) {
    if (typeof Worker !== 'undefined') {
        try {
            return await new Promise((resolve, reject) => {
                const worker = new Worker(new URL('./brep-worker.js', import.meta.url), { type: 'module' });
                worker.onmessage = ({ data }) => { worker.terminate(); if (data.error) reject(new Error(data.error)); else resolve(data.bodies); };
                worker.onerror = (event) => { worker.terminate(); event.preventDefault?.(); reject(new Error('worker failed')); };
                const copy = bytes.slice();
                worker.postMessage(copy.buffer, [copy.buffer]);
            });
        } catch {
            // A browser that can't start one reads them here.
        }
    }
    await ready();
    return readBrepBodies(bytes);
}

// Meshes many B-rep files, each in one of a few workers, and those with the same
// bodies in them once: a design made of others' parts can have hundreds of one
// screw, each in a file of its own. The arrays of such bodies are the same ones,
// so they aren't to be changed. `stop` ends the workers.
export function brepMesher() {
    const known = new Map();
    const idle = [];
    const all = new Set();
    // One ask at a time each, answered by its next message.
    const ask = (worker, message, transfer = []) => new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => { if (data.error) reject(new Error(data.error)); else resolve(data); };
        worker.onerror = (event) => { event.preventDefault?.(); reject(Object.assign(new Error('worker failed'), { lost: true })); };
        worker.postMessage(message, transfer);
    });
    const end = (worker) => { all.delete(worker); worker.terminate(); };
    // What the bodies are, and how to mesh them or not.
    async function look(bytes) {
        if (typeof Worker !== 'undefined') {
            let worker = idle.pop();
            try {
                if (!worker) {
                    worker = new Worker(new URL('./brep-worker.js', import.meta.url), { type: 'module' });
                    all.add(worker);
                }
                const copy = bytes.slice().buffer;
                const { alike, numbers } = await ask(worker, { look: copy }, [copy]);
                return {
                    alike, numbers,
                    mesh: () => ask(worker, { mesh: true }).then(({ bodies }) => bodies, (error) => { end(worker); throw error; }),
                    done: () => { if (all.has(worker)) idle.push(worker); },
                };
            } catch (error) {
                if (worker) end(worker);
                if (worker && !error.lost) throw error;
                // A browser that can't start one reads them here.
            }
        }
        await ready();
        return lookAtBrep(bytes);
    }
    return {
        // The first body made with each array of triangles, for the rest to be
        // copies of.
        firsts: new WeakMap(),
        async mesh(bytes) {
            const { alike, numbers, mesh, done } = await look(bytes);
            let bodies = alike && known.get(alike);
            if (bodies) done();
            else {
                bodies = (async () => { try { return await mesh(); } finally { done(); } })();
                if (alike) known.set(alike, bodies);
            }
            return (await bodies).map((body, k) => {
                if (!body || !numbers) return body;
                const { key, ...rest } = body;
                return Number.isFinite(numbers[k]) ? { ...rest, key: numbers[k] } : rest;
            });
        },
        stop() {
            all.forEach(end);
            idle.length = 0;
        },
    };
}

// Each drawn face's exact surface (a cylinder's radius and axis, a plane,
// ...) for measuring, matched to the B-rep's faces by where they are and
// how big: the display mesh keeps its faces in another order.
export function describeFaces(component, records, breps) {
    const faces = (triangles, starts) => Array.from(starts, (from, k) => {
        const to = k + 1 < starts.length ? starts[k + 1] : triangles.length / 9;
        let area = 0;
        const centre = [0, 0, 0];
        for (let t = from; t < to; t++) {
            const i = t * 9;
            const a = surfaceArea(triangles.subarray(i, i + 9));
            area += a;
            for (let c = 0; c < 3; c++) centre[c] += (a * (triangles[i + c] + triangles[i + 3 + c] + triangles[i + 6 + c])) / 3;
        }
        return { area, centre: centre.map((v) => v / (area || 1)) };
    });
    for (const body of component.bodies) {
        const at = records.findIndex((record) => nameOf(record) === body.name);
        const brep = at >= 0 ? breps[at] : null;
        if (!brep || !brep.surfaces || !body.faceStarts) continue;
        if (body.fromBrep) { body.faceSurfaces = brep.surfaces; continue; }
        const drawn = faces(body.triangles, body.faceStarts);
        const exact = faces(brep.triangles, brep.faceStarts).map((face, k) => ({ ...face, surface: brep.surfaces[k] }));
        const taken = new Set();
        body.faceSurfaces = drawn.map((face) => {
            let best = -1;
            let bestDistance = Infinity;
            exact.forEach((candidate, k) => {
                if (taken.has(k) || !candidate.surface) return;
                if (Math.abs(candidate.area - face.area) > Math.max(face.area * 0.05, 1e-4)) return;
                const distance = Math.hypot(...candidate.centre.map((v, c) => v - face.centre[c]));
                if (distance < bestDistance) { bestDistance = distance; best = k; }
            });
            if (best < 0 || bestDistance > 0.05) return null;
            taken.add(best);
            return exact[best].surface;
        });
    }
}


// Draws the bodies that were hidden when the design was saved (so have no
// display mesh) from their exact geometry, the B-rep in Breps.BlobParts,
// whose bodies come in the order of the design's body list. A drawn body
// must have the surface area Fusion recorded for it, within 3%, so a body
// drawn badly is left listed as before. They start switched off, as Fusion
// would show them.
export function drawHiddenBodies(component, records, breps) {
    const still = [];
    for (const name of component.hidden) {
        const at = records.findIndex((record) => nameOf(record) === name);
        const record = records[at];
        const brep = at >= 0 ? breps[at] : null;
        const area = brep ? surfaceArea(brep.triangles) : 0;
        if (!brep || !brep.triangles.length || Math.abs(area - record.area) > record.area * 0.03) {
            still.push(name);
            continue;
        }
        component.bodies.push({
            name, triangles: brep.triangles, normals: brep.normals, faceStarts: brep.faceStarts,
            edges: brep.edges, edgeStarts: brep.edgeStarts, area: record.area, hidden: true, fromBrep: true,
            volume: record.volume, centreOfMass: record.centre, inertia: record.inertia,
            faceSurfaces: brep.surfaces,
            appearance: record.appearance ?? null, faceAppearances: Array.from(brep.faceStarts, () => null),
        });
    }
    component.hidden = still;
}
