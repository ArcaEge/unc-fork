// The display meshes Fusion saved: its scene graph, and the buffers the
// graph points into.

import { moveBody } from '../../core/copies.js';
import { multiply, place } from '../../core/matrices.js';
import { atOnce } from '../../core/pace.js';
import { findLabels, lookIdAt, readString } from './bytes.js';
import { CURVES, readCurve } from './curves.js';

// Primitive types are Direct3D's topology numbers.
const LINE_LIST = 2;
const LINE_STRIP = 3;
const TRIANGLE_LIST = 4;
const TRIANGLE_STRIP = 5;

// The labels that say what the next mesh draws, and the ones that close a
// group: the faces and edges before a "Body" are that body's, the curves
// before a "Sketch3D" that sketch's.
const ROLES = new Set(['Face', 'Edge', 'SketchCurve', 'ProfileFace', 'ProfileEdge', 'SketchConstraint',
    'SketchDimension', 'OriginPlane', 'OriginAxis', 'OriginPoint', 'FTextNode', 'WorkGeometryClientType']);
const CLOSERS = new Set(['Body', 'Sketch3D', 'Component']);
// A component's content is drawn in its own coordinates, inside a
// "SingleNodeWorld", closed by a "Component" label and then an "Instance"
// node: the occurrence, whose transform places that content in the design.
// Content outside those worlds belongs to the root component.
const WORLD = 'SingleNodeWorld';
const INSTANCE = 'Instance';
// A component placed more than once is written out once. The world of each
// later placement has the first one's node id and then only this mark.
const END = 'WorldSerializerEndMark';
// Written before an occurrence's or a body's label when its light bulb was ever
// switched: a mask of where it is shown, zero when hidden.
const VISIBILITY = 'VisibilityAttribute';
const MESH = 'OgsSimpleMesh';
const FORMAT = 'VertexFormat';
// The points that Fusion last made of a sketch's curve, before the curve itself.
const KEPT = 'SimpleMesh';
// A node's placement: a 4x4 float matrix, column by column, 5 bytes after
// the label. The last one before a "Sketch3D" places that sketch's plane;
// its curves are written in the sketch's own 2D coordinates.
const TRANSFORM = 'TransformAttribute';
// What an occurrence is changed to where it is used, written after everything
// else: its place, its appearance and whether it is shown. The path after each
// says which occurrence, by those it is inside.
const MOVED = 'OverrideTransformAttribute';
const REPAINTED = 'FOverrideProteinEffectAttribute';
const SWITCHED = 'OverrideVisibilityAttribute';
const PASSIVE_PATH = 'PersistentPassiveNodePath';
// Written before a face's or a body's label with the id of the appearance
// Fusion paints it with. A face's own appearance wins over its body's.
const APPEARANCE = 'FProteinEffectAttribute';
// Written the same way before a body's faces, with the id of its physical
// material's appearance: what it looks like when it was given none.
const MATERIAL = 'FPrioritizedProteinAttribute';
// Construction geometry (and the origin's) is drawn as "WorkGeometryClientType"
// meshes: a plane as a filled quad and its outline. Its name follows in a text
// node, labelled with what it is; only the user's own planes are kept.
const WORK = 'WorkGeometryClientType';
const PLANE_NAME = 'ConstructionPlaneName';
const ORIGIN_NAMES = new Set(['OriginPlaneName', 'OriginAxisName', 'OriginPointName']);

// The first plain string (u32 length, then UTF-16) within `span` bytes of `from`.
function nextString(view, from, span) {
    for (let i = from; i + 6 < Math.min(view.byteLength, from + span); i++) {
        const length = view.getUint32(i, true);
        if (!length || length > 64 || view.getUint8(i + 5)) continue;
        const text = readString(view, i);
        if (text && /^[\p{L}\p{N}\p{P}\p{Zs}\p{S}]+$/u.test(text.text)) return text.text;
    }
    return null;
}

// The elements of a vertex format written out at `at`: how many floats a vertex
// is, where its normal is, and where they end. Null when there are too many.
function readFormat(view, at) {
    const count = view.getUint32(at, true);
    if (count > 16) return null;
    let stride = 0;
    let normal = -1;
    for (let k = 0; k < count; k++) {
        const type = view.getUint32(at + 4 + k * 24, true);
        const semantic = view.getUint32(at + 8 + k * 24, true);
        const offset = view.getUint32(at + 12 + k * 24, true);
        stride = Math.max(stride, offset + type + 1);
        if (semantic === 1) normal = offset;
    }
    return { stride, normal, end: at + 4 + count * 24 };
}

// Text and glyphs have vertex formats too, in records of their own that aren't
// read. One can be the first to use a format, which is then written out only
// there, so they are looked at for the meshes after them. `at` is where the
// label "VertexFormat" ends. Where a format is written out its first element
// is the position, two or three floats, and says so with their number less one.
function learnFormat(view, at, formats) {
    if (at + 4 > view.byteLength) return;
    const id = readString(view, at);
    if (!id || formats.has(id.text) || id.end + 8 > view.byteLength) return;
    const count = view.getUint32(id.end, true);
    const first = view.getUint32(id.end + 4, true);
    if (count < 1 || count > 16 || first < 1 || first > 3 || id.end + 4 + count * 24 > view.byteLength) return;
    const { stride, normal } = readFormat(view, id.end);
    formats.set(id.text, { stride, normal });
}

// One mesh record: its primitive type, then a vertex format (written out in
// full the first time an id appears, by reference after that), the vertex
// range in the stream, and, behind a flag byte, the index range. Every mesh
// is read far enough to learn its format, since a later one may refer to it;
// only wanted meshes are decoded.
function readMesh(view, at, formats, stream, wanted) {
    const primitive = view.getUint32(at + 24, true);
    const formatLabel = readString(view, at + 31, FORMAT);
    if (!formatLabel) return null;
    const id = readString(view, formatLabel.end);
    if (!id) return null;
    let q = id.end;
    if (view.getUint32(q + 4, true) !== 0) {
        const written = readFormat(view, q);
        if (!written) return null;
        formats.set(id.text, { stride: written.stride, normal: written.normal });
        q = written.end;
    }
    const format = formats.get(id.text);
    if (!format || !wanted) return null;
    const vertexAt = view.getUint32(q + 8, true);
    const vertexBytes = view.getUint32(q + 12, true);
    q += 16;
    const strideBytes = format.stride * 4;
    if (!strideBytes || vertexAt + vertexBytes > stream.byteLength || vertexBytes % strideBytes) return null;

    const count = vertexBytes / strideBytes;
    const data = new Float32Array(stream.buffer.slice(stream.byteOffset + vertexAt, stream.byteOffset + vertexAt + vertexBytes));
    const positions = new Float32Array(count * 3);
    const normals = format.normal >= 0 ? new Float32Array(count * 3) : null;
    for (let v = 0; v < count; v++) {
        const base = v * format.stride;
        positions.set(data.subarray(base, base + 3), v * 3);
        if (normals) normals.set(data.subarray(base + format.normal, base + format.normal + 3), v * 3);
    }

    let indices = null;
    if (view.getUint8(q) === 1) {
        const bufferLabel = readString(view, q + 1, 'AIndexBuffer');
        const bufferId = bufferLabel && readString(view, bufferLabel.end);
        if (!bufferId) return null;
        const indexAt = view.getUint32(bufferId.end + 5, true);
        const indexBytes = view.getUint32(bufferId.end + 9, true);
        if (indexAt + indexBytes > stream.byteLength || indexBytes % 4) return null;
        indices = new Uint32Array(stream.buffer.slice(stream.byteOffset + indexAt, stream.byteOffset + indexAt + indexBytes));
        for (const index of indices) if (index >= count) return null;
    }
    return { primitive, positions, normals, indices };
}

// The points kept with a sketch's curve, as a mesh like those above: a box (six
// floats) after its id, then a vertex format, the primitive type, a buffer's
// name and id, the format again and where the points are.
function readKept(view, at, formats, stream) {
    const id = readString(view, at);
    const label = id && readString(view, id.end + 25, FORMAT);
    const format = label && readString(view, label.end);
    if (!format) return null;
    let q = format.end;
    if (!readString(view, q + 5, 'VertexBuffer')) q = readFormat(view, q)?.end ?? view.byteLength;
    const primitive = view.getUint32(q, true);
    const buffer = readString(view, q + 5, 'VertexBuffer');
    const bufferId = buffer && readString(view, buffer.end);
    const again = bufferId && readString(view, bufferId.end + 2, FORMAT);
    const own = again && readString(view, again.end);
    if (!own) return null;
    q = own.end;
    if (view.getUint32(q + 4, true) !== 0) q = readFormat(view, q)?.end ?? view.byteLength;
    const { stride } = formats.get(own.text) || {};
    const from = view.getUint32(q + 8, true);
    const size = view.getUint32(q + 12, true);
    if (!stride || !size || size % (stride * 4) || from + size > stream.byteLength) return null;
    const data = new Float32Array(stream.buffer.slice(stream.byteOffset + from, stream.byteOffset + from + size));
    const positions = new Float32Array((data.length / stride) * 3);
    for (let v = 0; v * stride < data.length; v++) positions.set(data.subarray(v * stride, v * stride + 3), v * 3);
    return { primitive, positions, normals: null, indices: null };
}

// Line segments through points one after another.
function through(points) {
    const out = new Float32Array((points.length - 1) * 6);
    for (let k = 1; k < points.length; k++) {
        out.set(points[k - 1], k * 6 - 6);
        out.set(points[k], k * 6 - 3);
    }
    return out;
}

// Triangle and line lists the viewer can draw as they are.
function asTriangles(mesh) {
    const order = mesh.indices || Uint32Array.from({ length: mesh.positions.length / 3 }, (_, k) => k);
    if (mesh.primitive === TRIANGLE_LIST) return order;
    if (mesh.primitive !== TRIANGLE_STRIP) return null;
    const out = [];
    for (let k = 0; k + 2 < order.length; k++) {
        if (k % 2) out.push(order[k + 1], order[k], order[k + 2]);
        else out.push(order[k], order[k + 1], order[k + 2]);
    }
    return Uint32Array.from(out);
}

// Line segments as pairs of points.
function asSegments(mesh) {
    const p = mesh.positions;
    const order = mesh.indices || Uint32Array.from({ length: p.length / 3 }, (_, k) => k);
    const pairs = [];
    const step = mesh.primitive === LINE_LIST ? 2 : mesh.primitive === LINE_STRIP ? 1 : 0;
    if (!step) return null;
    for (let k = 0; k + 1 < order.length; k += step) {
        const a = order[k] * 3;
        const b = order[k + 1] * 3;
        pairs.push(p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2]);
    }
    return Float32Array.from(pairs);
}

function merge(parts, size) {
    const out = new Float32Array(parts.reduce((total, part) => total + part.length, 0));
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length; }
    return out.length >= size ? out : null;
}

// Where each part starts in merge(parts), counted in line segments: one part
// is one curve (an edge or a sketch curve), which is what measuring picks.
export function starts(parts) {
    const out = new Uint32Array(parts.length);
    let at = 0;
    parts.forEach((part, k) => { out[k] = at; at += part.length / 6; });
    return out;
}

// The rigid matrix at `at`, or null if there isn't one there.
function readPlacement(view, at) {
    if (at + 64 > view.byteLength) return null;
    const m = Array.from({ length: 16 }, (_, k) => view.getFloat32(at + k * 4, true));
    if (m[3] || m[7] || m[11] || m[15] !== 1 || !m.every(Number.isFinite)) return null;
    for (const c of [0, 4, 8]) if (Math.abs(Math.hypot(m[c], m[c + 1], m[c + 2]) - 1) > 1e-3) return null;
    return m;
}

// The next node id (sixteen hex digits, as a label) within `limit` bytes.
function nodeIdAfter(bytes, from, limit = 200) {
    for (let i = from; i + 36 <= Math.min(bytes.length, from + limit); i++) {
        if (bytes[i] !== 16 || bytes[i + 1] || bytes[i + 2] || bytes[i + 3]) continue;
        let id = '';
        for (let k = 0; k < 16; k++) {
            const c = bytes[i + 4 + k * 2];
            if (bytes[i + 5 + k * 2] || !((c >= 48 && c <= 57) || (c >= 65 && c <= 70))) { id = null; break; }
            id += String.fromCharCode(c);
        }
        if (id) return { id, end: i + 36 };
    }
    return null;
}

// Where a joint or a drag has moved an occurrence, the scene keeps its
// transform as it was made and adds an override that gives where it now is, in
// the design as a whole. An occurrence given an appearance, or switched on or
// off, inside another has an override that says so too. Each is by its path, the
// id of the root component and then of the occurrences down to that one: copies
// of a component share what is inside them, so its own id alone could be any of
// theirs. `roots` are the root components.
function readOverrides(world, view) {
    const overrides = { roots: new Set(), places: new Map(), looks: new Map(), shown: new Map() };
    for (const { label, end } of findLabels(world, new Set([MOVED, REPAINTED, SWITCHED]))) {
        const look = label === REPAINTED ? lookIdAt(world, view, end + 5) : null;
        const from = look?.end ?? end;
        const path = findLabels(world.subarray(from, Math.min(world.length, from + 400)), new Set([PASSIVE_PATH]))[0];
        const own = path && nodeIdAfter(world, from + path.end, 120);
        const along = own && occurrencesAt(view, own.end);
        if (!along) continue;
        overrides.roots.add(along[0]);
        const key = along.join();
        if (label === REPAINTED) {
            if (look) overrides.looks.set(key, look.id);
        } else if (label === SWITCHED) {
            overrides.shown.set(key, view.getUint32(end, true) !== 0);
        } else {
            const matrix = readPlacement(view, end + 5);
            if (matrix) overrides.places.set(key, matrix);
        }
    }
    return overrides;
}

// The root component and the occurrences in a node path, or null. The
// path is how many steps it has, then the id of each (big-endian, in twelve
// bytes): the root component, an occurrence in it, that one's component, an
// occurrence in that, and so on. One that ends on a component's own content is
// of something in it, not of an occurrence.
function occurrencesAt(view, at) {
    const count = at + 4 <= view.byteLength ? view.getUint32(at, true) : 0;
    if (count < 2 || count % 2 || count > 128 || at + 4 + count * 12 > view.byteLength) return null;
    const id = (k) => view.getUint32(at + 4 + k * 12 + 8, false);
    return [id(0), ...Array.from({ length: count / 2 }, (_, k) => id(k * 2 + 1))];
}

const linksOf = (frame) => [...frame.links.map(({ id, matrix, look }) => ({ id, matrix, parentInstance: frame.instance ?? null, ...(look ? { look } : {}) })), ...frame.children.flatMap(linksOf)];

// Which component worlds are written out once and placed again, by node id.
function repeatedWorlds(world, view, labels) {
    const repeated = new Set();
    const own = new Map();
    for (const { label, at, end } of labels) {
        if (label !== WORLD) continue;
        const node = nodeIdAfter(world, end, 120);
        if (!node) continue;
        const again = own.size > 0 && node.end + 4 < view.byteLength && readString(view, node.end, END) !== null;
        if (again) repeated.add(node.id);
        own.set(at, { id: node.id, again });
    }
    return { repeated, own };
}

// Puts everything inside a component's world where its occurrences do, from
// the outside in: each occurrence's content moves by its own transform, then
// by those of the occurrences around it (`outer`, innermost first), except
// that an override's place is already the design's. An appearance given to an
// occurrence is for the bodies in it that have none of their own. `along` is the
// path to here, empty outside the root component.
function settle(frame, overrides, along = [], outer = [], look = null) {
    const here = !along.length && overrides.roots.has(frame.component) ? [frame.component] : along;
    const changed = ({ occurrence, local }) => {
        const path = here.length ? [...here, occurrence] : here;
        const key = path.join();
        const moved = overrides.places.get(key);
        return { path, steps: moved ? [moved] : local ? [local, ...outer] : outer, look: overrides.looks.get(key) || look, shown: overrides.shown.get(key) };
    };
    frame.links = frame.links.flatMap((link) => {
        const { steps, look: own } = changed({ occurrence: link.id, local: link.local });
        const matrix = steps.reduce((inner, step) => (inner ? multiply(step, inner) : step), null);
        return link.local || steps !== outer ? [{ id: link.id, matrix, look: own }] : [];
    });
    for (const child of frame.children) {
        const { path, steps, look: own, shown } = changed(child);
        for (const group of child.groups) {
            for (const matrix of steps) {
                placeComponent(group, matrix);
                group.matrix = group.matrix ? multiply(matrix, group.matrix) : matrix;
            }
            if (group.matrix) group.offset = [group.matrix[12], group.matrix[13], group.matrix[14]];
            if (shown !== undefined) group.off = !shown;
            if (own) for (const body of group.bodies) body.appearance ||= own;
        }
        settle(child, overrides, path, steps, own);
    }
}

const copyArray = (array) => array && array.slice();
// Another of a component's content, to be put somewhere else.
export function copyGroup(group) {
    return {
        ...group,
        bodies: group.bodies.map((body) => ({ ...body, triangles: copyArray(body.triangles), normals: copyArray(body.normals), edges: copyArray(body.edges) })),
        sketches: group.sketches.map((sketch) => ({ ...sketch, lines: copyArray(sketch.lines) })),
        planes: group.planes.map((plane) => ({ ...plane, fill: copyArray(plane.fill), outline: copyArray(plane.outline) })),
    };
}
function copyFrame(frame, parent = null) {
    const copy = { ...frame, parent, links: frame.links.map((link) => ({ ...link })) };
    copy.groups = frame.groups.map((group) => ({ ...copyGroup(group), frame: copy }));
    copy.children = frame.children.map((child) => copyFrame(child, copy));
    return copy;
}
const groupsIn = (frame) => [...frame.groups, ...frame.children.flatMap(groupsIn)];

// How many of the points fall inside the box, grown a little.
function inside(lines, box) {
    let count = 0;
    for (let k = 0; k < lines.length; k += 3) {
        if ([0, 1, 2].every((a) => lines[k + a] >= box[a] - 0.5 && lines[k + a] <= box[a + 3] + 0.5)) count++;
    }
    return count;
}

// Moves one component's content to where its occurrence puts it. Bodies are
// always drawn in the component's own coordinates; sketches mostly are too,
// but some are already written where the design shows them, so a sketch
// keeps whichever position puts more of it beside the component's bodies.
export function placeComponent(component, m) {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    const sketches = component.sketches.filter((sketch) => sketch.lines);
    for (const body of component.bodies) {
        // (Where a copy's corners are only matters to a sketch.)
        if (moveBody(body, m) && !sketches.length) continue;
        for (let k = 0; k < body.triangles.length; k += 3) {
            for (let a = 0; a < 3; a++) {
                box[a] = Math.min(box[a], body.triangles[k + a]);
                box[a + 3] = Math.max(box[a + 3], body.triangles[k + a]);
            }
        }
    }
    for (const plane of component.planes || []) {
        place(plane.fill, m);
        if (plane.outline) place(plane.outline, m);
    }
    if (!sketches.length) return;
    const placed = sketches.map((sketch) => place(sketch.lines.slice(), m));
    const before = sketches.reduce((total, sketch) => total + inside(sketch.lines, box), 0);
    const after = placed.reduce((total, lines) => total + inside(lines, box), 0);
    if (after >= before) sketches.forEach((sketch, k) => { sketch.lines = placed[k]; });
}

// Newer Fusion (late 2026 on) packs the display meshes of a body's faces and
// edges into one buffer of their own, OGS/DefaultScene/Fusion_mesh_000, and
// gives no mesh node to each face or edge. The face's or edge's record holds,
// 49 bytes after its label: a layout (6: points with normals, as a line
// strip; 7: points with normals and texture coordinates, then indexed
// triangles), a zero, the byte offset in that buffer, and the number of
// position, normal and (layout 7) texture values and indices. Each point is
// written whole, its values one after another, and the indices (u32) follow
// the points.
const PACKED_AT = 49;
function readPacked(view, at, packed) {
    if (at + 28 > view.byteLength) return null;
    const layout = view.getUint32(at, true);
    if ((layout !== 6 && layout !== 7) || view.getUint32(at + 4, true) !== 0) return null;
    const offset = view.getUint32(at + 8, true);
    const position = view.getUint32(at + 12, true);
    if (!position || position % 3 || view.getUint32(at + 16, true) !== position) return null;
    const count = position / 3;
    const texture = layout === 7 ? view.getUint32(at + 20, true) : 0;
    const indexCount = layout === 7 ? view.getUint32(at + 24, true) : 0;
    if (texture % count || (layout === 7 && (!indexCount || indexCount % 3))) return null;
    const stride = 6 + texture / count;
    const vertexBytes = count * stride * 4;
    if (offset + vertexBytes + indexCount * 4 > packed.byteLength) return null;
    const start = packed.byteOffset + offset;
    const data = new Float32Array(packed.buffer.slice(start, start + vertexBytes));
    const positions = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    for (let v = 0; v < count; v++) {
        positions.set(data.subarray(v * stride, v * stride + 3), v * 3);
        normals.set(data.subarray(v * stride + 3, v * stride + 6), v * 3);
    }
    let indices = null;
    if (layout === 7) {
        indices = new Uint32Array(packed.buffer.slice(start + vertexBytes, start + vertexBytes + indexCount * 4));
        for (const index of indices) if (index >= count) return null;
    }
    return { primitive: layout === 7 ? TRIANGLE_LIST : LINE_STRIP, positions, normals, indices };
}

// Every body (faces as non-indexed triangles, plus its edges) and every sketch
// (its curves), grouped into components. Each group placed by an occurrence
// carries that occurrence's id as `instance`.
export const readScene = (...files) => atOnce(sceneIn(...files));

// The same, but it stops now and then to say how far it is, from 0 to 1. The
// bodies with the ids in `unseen` are left out.
export function* sceneIn(world, stream, packed = null, unseen = null) {
    const view = new DataView(world.buffer, world.byteOffset, world.byteLength);
    const formats = new Map();
    const components = [];
    let current = { bodies: [], sketches: [], planes: [], instance: null };
    let role = null;
    let faces = [];
    let faceNormals = [];
    let edges = [];
    let curves = [];
    // The sketch curve being read: where its kept points are, if it has any, and
    // whether it is drawn yet. `outlines` are those of the profiles, which go
    // along the same curves again, so they count only when a curve can't be read.
    let curve = null;
    let outlines = [];
    let unread = false;
    let appearance = null;
    let faceAppearance = null;
    let faceAppearances = [];
    let material = null;
    let placement = null;
    const originals = new Map();
    // Where the last visibility mask is that says hidden.
    let hiddenAt = -Infinity;
    let drawnAt = -Infinity;
    // The component worlds open around what is being read, innermost last.
    // A world's content is its component's; its "Component" label closes it
    // and the "Instance" after that places it, and everything in it, in the
    // world around it. The root component is the outermost.
    // `links` are the designs it links to, which are drawn in files of their
    // own: only where each goes is here.
    const frames = [{ groups: [], children: [], links: [], parent: null }];
    let closing = null;
    // The meshes of the construction plane being read, until its name says
    // whose they are.
    let work = { fill: [], outline: [] };
    // A face's mesh joins the body being collected, an edge's its edges, any
    // other line the sketch's curves.
    function take(kind, mesh) {
        if (kind === WORK) {
            const order = asTriangles(mesh);
            if (order) {
                const triangles = new Float32Array(order.length * 3);
                order.forEach((index, k) => triangles.set(mesh.positions.subarray(index * 3, index * 3 + 3), k * 3));
                work.fill.push(triangles);
            } else {
                const segments = asSegments(mesh);
                if (segments) work.outline.push(segments);
            }
        } else if (kind === 'Face') {
            const order = asTriangles(mesh);
            if (!order) return;
            const triangles = new Float32Array(order.length * 3);
            const normals = new Float32Array(order.length * 3);
            order.forEach((index, k) => {
                triangles.set(mesh.positions.subarray(index * 3, index * 3 + 3), k * 3);
                if (mesh.normals) normals.set(mesh.normals.subarray(index * 3, index * 3 + 3), k * 3);
            });
            faces.push(triangles);
            faceNormals.push(normals);
            faceAppearances.push(faceAppearance);
        } else {
            const segments = asSegments(mesh);
            if (segments) (kind === 'Edge' ? edges : kind === 'ProfileEdge' ? outlines : curves).push(segments);
        }
    }
    // Ends the sketch curve being read. One that isn't drawn yet has the points
    // kept with it, or is one that can't be read.
    const endCurve = () => {
        if (curve && !curve.drawn) {
            let kept;
            try { kept = curve.kept && readKept(view, curve.kept, formats, stream); } catch { kept = null; }
            const segments = kept ? asSegments(kept) : curve.exact;
            if (segments?.length) curves.push(segments);
            else unread = true;
        }
        curve = null;
    };
    const close = () => {
        if (current.bodies.length || current.sketches.length || current.planes.length) {
            components.push(current);
            const frame = frames[frames.length - 1];
            current.frame = frame;
            frame.groups.push(current);
        }
        current = { bodies: [], sketches: [], planes: [], instance: null };
        // Faces or curves no body or sketch claimed stay with their own node.
        faces = []; faceNormals = []; edges = []; faceAppearances = []; curves = [];
        curve = null; outlines = []; unread = false;
    };

    const labels = findLabels(world, new Set([...ROLES, ...CLOSERS, MESH, FORMAT, KEPT, ...CURVES, APPEARANCE, MATERIAL, TRANSFORM, VISIBILITY, WORLD, INSTANCE, PLANE_NAME, ...ORIGIN_NAMES]));
    yield 0.2;
    const { repeated, own } = repeatedWorlds(world, view, labels);
    yield 0.3;
    // A "Component" label closes a world only where an "Instance" follows
    // it before the next world or component label; others name something
    // else.
    const closesWorld = (k) => {
        for (let j = k + 1; j < labels.length; j++) {
            if (labels[j].label === INSTANCE) return true;
            if (labels[j].label === WORLD || labels[j].label === 'Component') return false;
        }
        return false;
    };
    for (let index = 0; index < labels.length; index++) {
        if (index % 500 === 0) yield 0.3 + 0.5 * (index / labels.length);
        const { label, at, end } = labels[index];
        if (label === PLANE_NAME) {
            // The plane's own name is the next string, a little way on.
            const name = nextString(view, end, 240);
            const fill = merge(work.fill, 9);
            if (fill) current.planes.push({ name, fill, outline: merge(work.outline, 6) });
            work = { fill: [], outline: [] };
            continue;
        }
        if (ORIGIN_NAMES.has(label)) {
            work = { fill: [], outline: [] };
            continue;
        }
        if (label === FORMAT) {
            learnFormat(view, end, formats);
            continue;
        }
        if (label === KEPT || CURVES.has(label)) {
            if (!curve || curve.drawn) continue;
            role = null;
            if (label === KEPT) { curve.kept = end; continue; }
            const exact = readCurve(view, labels[index]);
            if (!exact) continue;
            // The points kept with it are the better ones where it isn't in its box.
            curve.exact = through(exact.points);
            if (exact.sure || !curve.kept) { curves.push(curve.exact); curve.drawn = true; }
            continue;
        }
        if (label === TRANSFORM) {
            placement = end + 5;
            continue;
        }
        if (label === WORLD) {
            const { id, again } = own.get(at) || {};
            const original = again ? originals.get(id) : null;
            if (again) {
                // Only the "Instance" that places it follows.
                if (!original) continue;
                const parent = frames[frames.length - 1];
                closing = Object.assign(copyFrame(original, parent), { again: true });
                parent.children.push(closing);
                components.push(...groupsIn(closing));
                continue;
            }
            close();
            frames.push({ groups: [], children: [], links: [], parent: frames[frames.length - 1], id });
            continue;
        }
        if (label === VISIBILITY) {
            if (end + 4 <= view.byteLength && view.getUint32(end, true) === 0) hiddenAt = end;
        }
        if (label === INSTANCE) {
            // The occurrence's id sits 13 bytes before its label, big-endian
            // as the component's is, its transform in the attribute just before.
            if (!closing) {
                // (Its own visibility mask is always zero.)
                const id = view.getUint32(at - 13, false);
                const local = placement !== null && at - placement < 300 ? readPlacement(view, placement) : null;
                frames[frames.length - 1].links.push({ id, local });
                continue;
            }
            const frame = closing;
            closing = null;
            const near = placement !== null && at - placement < 300;
            frame.off = near && hiddenAt > placement;
            frame.local = near ? readPlacement(view, placement) : null;
            frame.occurrence = view.getUint32(at - 13, false);
            frame.instance = frame.occurrence;
            // A component with nothing of its own drawn (only components
            // inside it) still has its place in the browser.
            if (!frame.groups.length && (frame.children.length || frame.links.length)) {
                const empty = { bodies: [], sketches: [], planes: [], instance: null, frame };
                components.push(empty);
                frame.groups.push(empty);
            }
            for (const group of frame.groups) {
                group.instance = frame.instance;
                group.off = frame.off;
                group.componentId = frame.component;
                group.offset = [0, 0, 0];
                group.matrix = null;
            }
            // What is inside another of a component is another too.
            const renumber = (f) => {
                for (const child of f.children) {
                    child.instance = `${f.instance}/${child.instance}`;
                    for (const group of child.groups) group.instance = child.instance;
                    renumber(child);
                }
            };
            if (frame.again) renumber(frame);
            continue;
        }
        if (label === APPEARANCE || label === MATERIAL) {
            const id = lookIdAt(world, view, end + 5)?.id ?? null;
            if (label === APPEARANCE) appearance = id;
            else material = id;
            continue;
        }
        if (ROLES.has(label)) {
            endCurve();
            if (label === 'SketchCurve') curve = { kept: 0, exact: null, drawn: false };
            role = label;
            drawnAt = at;
            faceAppearance = label === 'Face' ? appearance : null;
            appearance = null;
            // A newer file's face or edge carries its mesh in its record.
            if (packed && (label === 'Face' || label === 'Edge' || label === 'ProfileEdge')) {
                let mesh;
                try { mesh = readPacked(view, end + PACKED_AT, packed); } catch { mesh = null; }
                if (mesh) {
                    take(label, mesh);
                    role = null;
                }
            }
            continue;
        }
        if (label === 'Body') {
            // Its id is where a component's is.
            const left = unseen !== null && at >= 13 && unseen.has(view.getUint32(at - 13, false));
            const triangles = left ? null : merge(faces, 9);
            if (triangles) {
                current.bodies.push({
                    triangles, normals: merge(faceNormals, 9), edges: merge(edges, 6), edgeStarts: starts(edges),
                    faceStarts: starts(faces.map((face) => ({ length: face.length * 2 }))).map((at) => at / 3),
                    faceAppearances, appearance, material, name: null,
                    ...(hiddenAt > drawnAt ? { hidden: true } : {}),
                });
            }
            faces = []; faceNormals = []; edges = []; faceAppearances = [];
            appearance = null;
            material = null;
            // A mesh with no label of its own after it is no face, such as the
            // disc that marks a joint origin.
            role = null;
            continue;
        }
        if (label === 'Sketch3D') {
            endCurve();
            if (unread || !curves.length) curves.push(...outlines);
            // Kept even when empty, so the sketches line up with the
            // design's list of them, which is where their names come from.
            const lines = merge(curves, 6);
            const matrix = placement === null ? null : readPlacement(view, placement);
            current.sketches.push({ lines: lines && matrix ? place(lines, matrix) : lines, lineStarts: starts(curves), name: null });
            curves = []; outlines = []; unread = false;
            continue;
        }
        if (label === 'Component') {
            if (!closesWorld(index)) continue;
            close();
            // The design's id of the component, big-endian, 13 bytes before.
            const id = at >= 13 ? view.getUint32(at - 13, false) : null;
            if (frames.length > 1) {
                closing = frames.pop();
                closing.component = id;
                if (repeated.has(closing.id)) originals.set(closing.id, copyFrame(closing));
                frames[frames.length - 1].children.push(closing);
            } else {
                frames[0].component = id;
            }
            continue;
        }
        if (label !== MESH) continue;
        // A mesh only counts when a label just said what it is; constraint
        // glyphs and dimension text sit in unlabelled nodes and are skipped.
        const kind = role;
        role = null;
        if (kind) drawnAt = at;
        if (kind === 'SketchCurve' && curve) curve.drawn = true;
        const wanted = kind === 'Face' || kind === 'Edge' || kind === 'SketchCurve' || kind === 'ProfileEdge' || kind === WORK;
        let mesh;
        try { mesh = readMesh(view, end, formats, stream, wanted); } catch { mesh = null; }
        if (mesh) take(kind, mesh);
    }
    close();
    yield 0.8;
    const overrides = readOverrides(world, view);
    yield 0.9;
    settle(frames[0], overrides);
    // Each group says which occurrence's group it sits in, if any.
    for (const group of components) {
        group.parentInstance = group.frame?.parent?.instance ?? null;
        delete group.frame;
    }
    components.links = linksOf(frames[0]);
    return components;
}

