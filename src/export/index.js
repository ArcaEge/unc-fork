// Writes some of a design's bodies to a file.

import { exactShape } from '../core/exact.js';
import { writeStl, writeThreeMf } from './mesh.js';
import { writeStep } from './step.js';

export const FORMATS = {
    step: { label: 'STEP', extension: 'step', type: 'model/step', write: writeStep },
    '3mf': { label: '3MF', extension: '3mf', type: 'model/3mf', write: writeThreeMf },
    stl: { label: 'STL', extension: 'stl', type: 'model/stl', write: writeStl },
};

const breath = () => new Promise((resolve) => { setTimeout(resolve); });

// `parts` are { name, bodies }, a component and those of its bodies to write:
// the finished ones, or a rollback's. Gives { blob, extension, flat }, where
// `flat` are the bodies a STEP file has only flat faces for, since the design
// has no exact shape of them.
export async function exportBodies(design, parts, format, { name = design.name || design.rootName || 'Design', onProgress = () => {}, signal } = {}) {
    const { write, extension, type } = FORMATS[format];
    const total = parts.reduce((sum, part) => sum + part.bodies.length, 0);
    let done = 0;
    let rested = performance.now();
    const given = new Map();
    const list = parts.map((part) => ({
        name: part.name || name,
        bodies: part.bodies.map((body) => {
            // (A copy's triangles are worked out for whoever reads them.)
            const one = { name: body.name || 'Body', color: body.color || null, colors: body.colors || null, shape: null, get triangles() { return body.triangles; } };
            given.set(one, body);
            return one;
        }),
    }));
    const onBody = async (one) => {
        onProgress({ done: done++, total });
        // Lets the page draw.
        if (performance.now() - rested > 30) { await breath(); rested = performance.now(); }
        signal?.throwIfAborted();
        if (format === 'step') one.shape = await exactShape(design, given.get(one));
        signal?.throwIfAborted();
    };
    const { pieces, flat } = await write(list, { name, onBody });
    return { blob: new Blob(pieces, { type }), extension, flat: flat.map((one) => given.get(one)) };
}
