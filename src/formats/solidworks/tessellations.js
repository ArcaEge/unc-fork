// The meshes an assembly keeps of its parts.

import { bodyFrom } from '../../kernels/shared.js';
import { copyBody, undo } from '../../core/copies.js';
import { multiply } from '../../core/matrices.js';
import { meshOf, paint, readFaces } from './display.js';
import { find, section, strings } from './sections.js';

// FaceTessellations/Directory says where each component's faces are: its name,
// then an id, then the section that holds them; its faces start at that id in
// the section. Components that are the same part have one mesh between them:
// the others have the first one's id in place of a section's name, before an
// id of their own that is nowhere else. So any id that is known, found between
// a component's name and the next one's, is that of its mesh.
//
// Gives [{ name, mesh }], where mesh is { owner, bytes }: the name of the
// component it is written for, and its part of the section.
export async function readTessellations(sections, directory, status) {
    const components = [];
    const meshes = new Map();
    for (const { at, text } of strings(directory)) {
        const last = components[components.length - 1];
        if (text.includes('@')) {
            if (last) last.to = at;
            components.push({ name: text, from: at + 4 + text.length * 2, to: directory.length, mesh: null });
        } else if (last && at >= 8 && /^\d{3}-\d{3}-\d{3}$/.test(text)) {
            const id = directory.subarray(at - 8, at);
            if (!meshes.has(String(id))) meshes.set(String(id), { owner: last.name, chunk: text, id });
            last.mesh ||= meshes.get(String(id));
        }
    }
    for (const component of components) {
        for (let at = component.from; !component.mesh && at + 8 <= component.to; at++) {
            // (Most of it is zeros, which are no id.)
            const id = directory.subarray(at, at + 8);
            if (id.some(Boolean)) component.mesh = meshes.get(String(id)) || null;
        }
    }
    const all = [...meshes.values()];
    for (const name of new Set(all.map((mesh) => mesh.chunk))) {
        status({ stage: 'unpacking', what: 'parts' });
        const chunk = await section(sections, `FaceTessellations/${name}`);
        const held = all.filter((mesh) => mesh.chunk === name);
        for (const mesh of held) mesh.start = chunk ? find(chunk, mesh.id) : -1;
        for (const mesh of held) {
            const ends = held.filter((other) => other.start > mesh.start).map((other) => other.start);
            mesh.bytes = mesh.start < 0 ? null : chunk.subarray(mesh.start, ends.length ? Math.min(...ends) : chunk.length);
        }
    }
    return components.filter((component) => component.mesh?.bytes).map(({ name, mesh }) => ({ name, mesh }));
}

// How many faces a mesh has, 0 where none can be read.
export function countFaces(mesh) {
    if (!mesh.made) {
        const faces = readFaces(mesh.bytes);
        mesh.count = faces.length;
        // Each face that is kept has its own number for a colour.
        mesh.made = meshOf(faces, faces.map((_, f) => f));
        mesh.painted = new Map();
    }
    return mesh.count;
}

// A 3×4 by rows as a 4×4 by columns.
const columns = (m) => [0, 1, 2, 3].flatMap((k) => [m[k], m[4 + k], m[8 + k], k === 3 ? 1 : 0]);

// A mesh as a body where `matrix` puts it, with a colour or null for each face.
// `rigid` is that place in centimetres, or null where it is mirrored or scaled.
// All but the first that aren't are copies of the first.
export function placedBody(mesh, matrix, rigid, colours) {
    const copied = rigid && mesh.first;
    const body = copied
        ? copyBody(mesh.first.body, multiply(columns(rigid), undo(columns(mesh.first.rigid))))
        : bodyFrom([mesh.made], matrix);
    if (rigid) mesh.first ||= { body, rigid };
    // What was the first one's own.
    if (copied) for (const key of ['color', 'colors', 'material', 'hidden']) delete body[key];
    // Bodies painted alike share the list of colours.
    const kept = mesh.made.colours.map((f) => colours[f]);
    const look = kept.join(';');
    const same = mesh.painted.get(look);
    if (same?.color) body.color = same.color;
    if (same?.colors) body.colors = same.colors;
    if (!same) mesh.painted.set(look, paint(body, kept));
    return body;
}
