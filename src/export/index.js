// Writes some of a design's bodies to a file.

import { exactShape } from '../core/exact.js';
import { writerOf } from './cadmpeg.js';
import { writeStl, writeThreeMf } from './mesh.js';

// Those with `exact` take bodies' exact shapes; the others are of triangles.
export const FORMATS = {
    step: { label: 'STEP', extension: 'step', type: 'model/step', exact: true, write: writerOf('step', { plain: false }) },
    iges: { label: 'IGES', extension: 'igs', type: 'model/iges', exact: true, write: writerOf('iges', { one: true, loose: true }) },
    x_b: { label: 'Parasolid', extension: 'x_b', type: 'model/vnd.parasolid.transmit.binary', exact: true, write: writerOf('xt', { seams: false }) },
    sldprt: { label: 'SolidWorks', extension: 'sldprt', type: 'application/octet-stream', exact: true, write: writerOf('sldprt', { one: true }) },
    f3d: { label: 'Fusion', extension: 'f3d', type: 'application/octet-stream', exact: true, write: writerOf('f3d', { one: true }) },
    fcstd: { label: 'FreeCAD', extension: 'FCStd', type: 'application/x-extension-fcstd', exact: true, write: writerOf('fcstd', { one: true, seams: true }) },
    '3dm': { label: 'Rhino', extension: '3dm', type: 'model/vnd.3dm', exact: true, write: writerOf('rhino', { seams: 'halves', loose: true }) },
    solidcraft: { label: 'SolidCraft', extension: 'solidcraft', type: 'application/octet-stream', exact: true, write: writerOf('solidcraft') },
    usdz: { label: 'OpenUSD', extension: 'usdz', type: 'model/vnd.usdz+zip', exact: true, write: writerOf('usd:usdz') },
    '3mf': { label: '3MF', extension: '3mf', type: 'model/3mf', write: writeThreeMf },
    stl: { label: 'STL', extension: 'stl', type: 'model/stl', write: writeStl },
};

const breath = () => new Promise((resolve) => { setTimeout(resolve); });

// `parts` are { name, bodies }, a component and those of its bodies to write:
// the finished ones, or a rollback's. Gives { blob, extension, flat, losses },
// where `flat` are the bodies that a file of exact shapes has only flat faces
// for: the design has no exact shape of them or, for those that are in `refused`
// too, the format can't hold it. `losses` is what else the format can't hold, as
// { severity, message }.
export async function exportBodies(design, parts, format, { name = design.name || design.rootName || 'Design', onProgress = () => {}, signal } = {}) {
    const { write, extension, type, exact } = FORMATS[format];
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
        if (exact) one.shape = await exactShape(design, given.get(one));
        signal?.throwIfAborted();
    };
    const { pieces, flat, refused = [], losses = [] } = await write(list, { name, up: design.upAxis, onBody, signal });
    return { blob: new Blob(pieces, { type }), extension, flat: flat.map((one) => given.get(one)), refused: refused.map((one) => given.get(one)), losses };
}
