// Draws Fusion bodies from their exact geometry (B-rep), for the bodies a
// design file has no display mesh of: Fusion saves meshes only for what was
// shown, but every body's B-rep is in Breps.BlobParts, and for rolling a
// design back along its timeline.
//
// The .smbh file there is Autodesk ShapeManager's binary format (an ACIS
// SAB file). The WebAssembly module reads it (crates/fusion):
// its records, the modelling kernel's own undo history after them, and
// each body's lumps, shells, faces, loops and edges, meshed on the faces'
// planes, cylinders and cones, spheres, tori and B-spline surfaces.

import { closeSab, openSab, sabAlike, sabBodies, sabShape, sabStates } from '../../kernels/fusion.js';

// Every body of the saved design, in Fusion's order (Body1 first), each as
// the display bodies are: non-indexed triangles with normals, where each
// face's triangles start (`faceStarts`), and its edges as line segments
// (`edges`, one curve per `edgeStarts` entry). A body some later feature
// used up comes back as null.
export function readBrepBodies(bytes) {
    const file = openSab(bytes);
    try {
        return sabBodies(file, null);
    } finally {
        closeSab(file);
    }
}

// The same in two parts, for bodies that may have been meshed already: what they
// are made from, which other files' can be too (sabAlike), and `mesh()`, which
// gives them. `done()` lets go of the file.
export function lookAtBrep(bytes) {
    const file = openSab(bytes);
    return { ...sabAlike(file), mesh: () => sabBodies(file, null), done: () => closeSab(file) };
}

// The exact shape of the `k`-th of them, as numbers (sabShape).
export function readBrepShape(bytes, k) {
    const file = openSab(bytes);
    try {
        return sabShape(file, null, k);
    } finally {
        closeSab(file);
    }
}

// Once a history is no longer held, the module forgets its file.
const forgetFile = new FinalizationRegistry((file) => closeSab(file));

// The design's bodies as they stood at each step of its timeline, from the
// kernel's own history in the file: a function of a state number that gives
// that state's bodies (as readBrepBodies does, each also saying which of
// the finished model's bodies it is, as `finished`), or null without a
// history. `shape(number, k)` gives the exact shape of one. Each state's bodies are kept unless `keep` is false, for a caller
// that keeps them itself.
export function readBrepHistory(bytes, { keep = true } = {}) {
    const file = openSab(bytes);
    const states = sabStates(file);
    if (!states || !states.length) {
        closeSab(file);
        return null;
    }
    const cache = new Map();
    const at = (number) => {
        if (!keep) return sabBodies(file, number);
        if (!cache.has(number)) cache.set(number, sabBodies(file, number));
        return cache.get(number);
    };
    at.states = states;
    at.shape = (number, k) => sabShape(file, number, k);
    forgetFile.register(at, file);
    return at;
}
