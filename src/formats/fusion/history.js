// The bodies as they were at each step of the timeline.

import { giveExact } from '../../core/exact.js';
import { place, rotate } from '../../core/matrices.js';
import { cross, length } from '../../core/vectors.js';
import { kernelShape } from '../../export/kernel-shape.js';
import { findUtf16 } from './bytes.js';
import { centreOfMass, nameOf, surfaceArea } from './names.js';
import { guidsIn } from './undrawn.js';

// The biggest B-rep this reads its history from, unpacked.
const HISTORY_LIMIT = 96 * 1048576;

// The archive's entry with the design's B-rep: the one that has its history,
// or failing that (a design made without one) the one there is. Or null.
export function exactEntry(entries) {
    const all = [...entries.entries()];
    const entry = (all.find(([name]) => /Breps\.BlobParts\/[^/]+\.smbh$/.test(name)) || all.find(([name]) => /Breps\.BlobParts\/[^/]+\.smb$/.test(name)))?.[1];
    return entry && entry.size <= HISTORY_LIMIT ? entry : null;
}

// The appearance a design's material record uses: the first appearance id
// after the record's own (lower-case) id.
const lookCache = new WeakMap();
export function lookOf(bulk, id) {
    if (!lookCache.has(bulk)) lookCache.set(bulk, new Map());
    const cache = lookCache.get(bulk);
    if (!cache.has(id)) {
        cache.set(id, lookPast(bulk, findUtf16(bulk, id, 0, bulk.length)));
    }
    return cache.get(id);
}
function lookPast(bulk, at) {
    if (at < 0) return null;
    const text = new TextDecoder('utf-16le').decode(bulk.subarray(at - (at % 2 ? 1 : 0), Math.min(bulk.length, at + 480) & ~1));
    return text.slice(36).match(/[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/)?.[0] || null;
}
// Finds many of them in one go, for lookOf to have.
export function findLooks(bulk, ids) {
    if (!lookCache.has(bulk)) lookCache.set(bulk, new Map());
    const cache = lookCache.get(bulk);
    for (const [id, places] of guidsIn(bulk, ids.filter((id) => !cache.has(id)))) cache.set(id, lookPast(bulk, places[0] ?? -1));
}

// The design's bodies at each step, from the modelling kernel's own undo
// history kept with the B-rep: a function of a timeline feature's state
// number giving that step's bodies, named and coloured as the finished
// model's are, with the `states` there are (none in a file without the
// history), and `hidden`, which gives the finished model's hidden bodies.
// The history is in the archive's `entry`, and `crew` reads it (crew.js).
// `records` says what the design knows of its bodies (or, not `own`, of every
// component's), and `m` places them: a component's B-rep is in its own
// coordinates. A `bare` component has no body left at the end, hidden or not.
export async function readHistoryOf(crew, entry, component, { records, own, bare = false }, m, faceColour) {
    if (!entry || entry.size > HISTORY_LIMIT) return null;
    const at = await crew.open(entry);
    const placed = (brep) => {
        if (!m) return brep;
        const triangles = place(Float32Array.from(brep.triangles), m);
        const normals = brep.normals ? rotate(Float32Array.from(brep.normals), m) : brep.normals;
        const edges = brep.edges ? place(Float32Array.from(brep.edges), m) : brep.edges;
        return { ...brep, triangles, normals, edges };
    };
    // The finished model's bodies, and which drawn one each is, or null: a
    // body the scene doesn't show was hidden when the file was saved.
    const finals = new Map();
    // Where each is in the last state's list.
    const places = new Map();
    const last = at.states[at.states.length - 1];
    (await at.state(last)).forEach((brep, k) => {
        if (!brep?.triangles.length || brep.finished < 0) return;
        finals.set(brep.finished ?? k, brep);
        places.set(brep.finished ?? k, k);
    });
    const shown = matchDrawn(finals, component.bodies, placed);
    // Those that what is drawn can't be a picture of: its own mesh says more
    // than the shape of another body would.
    const others = new Set([...shown].filter(([k, body]) => body && !sameSurface(finals.get(k).triangles, body.triangles)).map(([k]) => k));
    const names = matchRecords(finals, shown, records, own);
    // Without a history nothing is drawn from these again but hidden bodies.
    if (last === null) for (const [k, body] of shown) if (body) finals.delete(k);
    const painted = component.bodies.filter((body) => !body.hidden && colorOf(body)).map((body) => ({ body, box: boxOf(body.triangles) })).filter(({ box }) => box);
    const overlapping = (triangles) => {
        const box = boxOf(triangles);
        if (!box) return null;
        let best = null;
        let most = 0;
        for (const { body, box: other } of painted) {
            let shared = 1;
            for (let a = 0; a < 3; a++) shared *= Math.max(0, Math.min(box[a + 3], other[a + 3]) - Math.max(box[a], other[a]));
            // As a share of both boxes, so a big body around a small one
            // doesn't win for being big.
            const size = (b) => (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]);
            const share = shared / (size(box) + size(other) - shared || 1);
            if (share > most) { most = share; best = body; }
        }
        return best;
    };
    // Colour where the finished model has its shown bodies: a cell grid of
    // their faces' colours, so a face that ends up part of one (a pad that
    // becomes the track) is painted as that part is.
    let grid = null;
    // The box is about 160 cells across, so a cell further off holds nothing.
    const cell = (x, y, z) => {
        const [i, j, k] = [x - grid.corner[0], y - grid.corner[1], z - grid.corner[2]];
        return i >= 0 && j >= 0 && k >= 0 && i < 1024 && j < 1024 && k < 1024 ? (i * 1024 + j) * 1024 + k : -1;
    };
    const paintFromFinished = (brep, triangles) => {
        if (!painted.length || !brep.faceStarts?.length) return null;
        if (!grid) {
            const all = boxOf(Float32Array.from(painted.flatMap(({ box }) => [box[0], box[1], box[2], box[3], box[4], box[5]])));
            const size = Math.max(all[3] - all[0], all[4] - all[1], all[5] - all[2]) / 160 || 1;
            // Cells are numbered from the box's corner, which none is before.
            const corner = [0, 1, 2].map((a) => Math.floor(all[a] / size) - 1);
            grid = { size, corner, cells: new Map() };
            for (const { body } of painted) {
                const one = colorOf(body);
                const q = body.triangles;
                for (let k = 0; k < q.length; k += 9) {
                    const at = (a) => Math.floor((q[k + a] + q[k + 3 + a] + q[k + 6 + a]) / 3 / size);
                    const key = cell(at(0), at(1), at(2));
                    if (grid.cells.has(key)) continue;
                    grid.cells.set(key, body.colors ? [body.colors[k], body.colors[k + 1], body.colors[k + 2]] : one);
                }
            }
        }
        const near = (p) => {
            const c = p.map((v) => Math.floor(v / grid.size));
            for (let r = 0; r <= 2; r++) {
                for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) for (let z = -r; z <= r; z++) {
                    if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) !== r) continue;
                    const at = cell(c[0] + x, c[1] + y, c[2] + z);
                    const hit = at < 0 ? null : grid.cells.get(at);
                    if (hit) return hit;
                }
            }
            return null;
        };
        const colors = new Float32Array(triangles.length);
        let any = false;
        const starts = [...brep.faceStarts, triangles.length / 9];
        for (let f = 0; f + 1 < starts.length; f++) {
            if (starts[f + 1] <= starts[f]) continue;
            // The face's middle triangle stands for it.
            const t = 9 * Math.floor((starts[f] + starts[f + 1]) / 2);
            const rgb = near([0, 1, 2].map((a) => (triangles[t + a] + triangles[t + 3 + a] + triangles[t + 6 + a]) / 3));
            if (rgb) any = true;
            for (let v = starts[f] * 9; v < starts[f + 1] * 9; v += 3) colors.set(rgb || [0.63, 0.63, 0.63], v);
        }
        return any ? colors : null;
    };
    const exactly = async (number, k, matrix = m) => {
        const numbers = await at.shape(number, k);
        return numbers && kernelShape(numbers, matrix);
    };
    const stateAt = async (number) => (await at.state(number)).flatMap((brep, k) => drawnAt(brep).map((body) => giveExact(body, () => exactly(number, k))));
    const drawnAt = (brep) => {
        if (!brep || !brep.triangles.length) return [];
        const finished = brep.finished >= 0 ? shown.get(brep.finished) : undefined;
        const name = finished?.name || names.get(brep.finished)?.name || 'Body';
        // A body just as it ends up is drawn from Fusion's own mesh of it.
        const final = finals.get(brep.finished);
        if (finished && final && sameMesh(final.triangles, brep.triangles)) {
            return [{ ...finished, of: finished, hidden: Boolean(finished.hidden), fromBrep: Boolean(finished.hidden) }];
        }
        const body = placed(brep);
        // A body the finished model no longer shows takes, face by face,
        // the colour of the finished model where the face lies, or else the
        // colour of the shown body whose place best matches its own.
        const look = finished && colorOf(finished) ? finished : overlapping(body.triangles);
        return [{
            name, triangles: body.triangles, normals: body.normals, faceStarts: brep.faceStarts,
            edges: body.edges, edgeStarts: brep.edgeStarts, faceSurfaces: brep.surfaces, fromBrep: true,
            // A finished body the scene doesn't draw was hidden.
            of: finished || null,
            hidden: (finished === null && !bare) || Boolean(finished?.hidden),
            appearance: finished?.appearance ?? null, faceAppearances: Array.from(brep.faceStarts, () => null),
            // Painted as the body ends up: its faces may change, but Fusion
            // keeps the body's appearance as the timeline rolls back.
            color: look ? colorOf(look) : null,
            // Faces with an appearance of their own, painted with it.
            colors: facesPainted(brep, body.triangles, faceColour, look ? colorOf(look) : null)
                || (finished && colorOf(finished) ? null : paintFromFinished(brep, body.triangles)),
            opacity: look?.opacity,
            appearanceName: look?.appearanceName,
        }];
    };
    stateAt.states = at.states.filter((number) => number !== null);
    stateAt.ahead = at.ahead;
    // One of the finished model's bodies' exact shape, or null; placed by
    // `matrix` where it is for a copy of it elsewhere.
    stateAt.exact = async (body, matrix) => {
        const [k] = [...shown].find(([, one]) => one === body) || [];
        return k === undefined || others.has(k) ? null : exactly(last, places.get(k), matrix);
    };
    // The bodies that were hidden when the file was saved, made the first time
    // they are asked for, and the names of any that came out wrong. They start
    // switched off, as Fusion would show them.
    let hidden = null;
    stateAt.hidden = () => {
        if (hidden) return hidden;
        hidden = { bodies: [], refused: [] };
        if (bare) return hidden;
        const most = 10 * Math.max(...[...shown.values()].map((body) => across(body?.triangles)), ...[...names.keys()].map((k) => across(finals.get(k).triangles)));
        for (const [k, brep] of finals) {
            if (shown.get(k)) continue;
            const { name = `Body${k + 1}`, record } = names.get(k) || {};
            // In a design of several components, one the design has no record
            // of is only what its features were made with.
            if (!record && !own) continue;
            // Only one that matches nothing the design knows can be so wrong
            // as to be many times the size of all the others.
            if (!record && most > 0 && across(brep.triangles) > most) {
                hidden.refused.push(name);
                continue;
            }
            const { triangles, normals, edges } = placed(brep);
            const body = {
                name, triangles, normals, faceStarts: brep.faceStarts, edges, edgeStarts: brep.edgeStarts,
                faceSurfaces: brep.surfaces, hidden: true, fromBrep: true, area: record?.area ?? surfaceArea(triangles),
            };
            if (record?.volume) body.volume = record.volume;
            if (record?.centre) body.centreOfMass = m ? placePoint(record.centre, m) : record.centre;
            if (record?.inertia && !m) body.inertia = record.inertia;
            faceColour.paint(body, record?.appearance, brep.faceMaterials);
            shown.set(k, body);
            hidden.bodies.push(body);
        }
        return hidden;
    };
    return stateAt;
}

// Which drawn body each of the finished model's is, or null, by size and
// place, nearest first: the B-rep's own mesh of a swept or blended face can
// stray a little from Fusion's. A body can have been made from a copy of a
// hidden one and fill the same box, so how much surface they have and where
// the middle of it is count as much as the box does.
function matchDrawn(finals, bodies, placed) {
    const drawn = bodies.map(({ triangles }) => ({ box: boxOf(triangles), ...surfaceOf(triangles) }));
    const shown = new Map([...finals.keys()].map((k) => [k, null]));
    const pairs = [];
    for (const [k, brep] of finals) {
        const { triangles } = placed(brep);
        const box = boxOf(triangles);
        const { area, middle } = surfaceOf(triangles);
        const size = Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]);
        drawn.forEach((d, j) => {
            if (!d.box) return;
            const off = Math.max(...d.box.map((v, a) => Math.abs(v - box[a])));
            // One further off is only its when nothing else is: every drawn
            // body is one of these.
            if (!(off < size * 0.5 || off < 0.05)) return;
            const unlike = (off + Math.hypot(...middle.map((v, a) => v - d.middle[a]))) / (size || 1) + Math.abs(area - d.area) / (Math.max(area, d.area) || 1);
            pairs.push([unlike, k, j, off < Math.max(0.05, size * 0.15)]);
        });
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const taken = new Set();
    for (const near of [true, false]) {
        for (const [, k, j, close] of pairs) {
            if (close !== near || shown.get(k) || taken.has(j)) continue;
            shown.set(k, bodies[j]);
            taken.add(j);
        }
    }
    return shown;
}

// Whether two meshes can be of one body, by how much surface they have: the two
// that a file has of a body are within 1% of each other.
function sameSurface(a, b) {
    const [one, other] = [surfaceArea(a), surfaceArea(b)];
    return Math.abs(one - other) <= Math.max(one, other) * 0.03;
}

// How much surface some triangles have, and where the middle of it is.
function surfaceOf(triangles) {
    let area = 0;
    const middle = [0, 0, 0];
    for (let k = 0; k < (triangles?.length || 0); k += 9) {
        const [ax, ay, az, bx, by, bz, cx, cy, cz] = triangles.subarray(k, k + 9);
        const one = length(cross([bx - ax, by - ay, bz - az], [cx - ax, cy - ay, cz - az])) / 2;
        area += one;
        middle[0] += one * (ax + bx + cx) / 3;
        middle[1] += one * (ay + by + cy) / 3;
        middle[2] += one * (az + bz + cz) / 3;
    }
    return { area, middle: middle.map((v) => v / (area || 1)) };
}

// What the design says of each of the finished model's bodies that isn't
// drawn: { name, record }, by surface area and centre of mass, nearest first.
// (The list keeps bodies that are gone, so a place in it says little.) Where
// the list is this component's `own`, it is in the bodies' order: one whose
// size it has wrong goes by those either side of it, for its name alone.
function matchRecords(finals, shown, records, own) {
    // A drawn body's own area is its record's: where alike ones share it, the
    // nearest is its.
    const free = records.filter((record) => record.area > 0);
    for (const [k, body] of shown) {
        if (!body?.area) continue;
        const centre = centreOfMass(finals.get(k).triangles);
        const far = (record) => (centre && record.centre ? Math.hypot(...centre.map((v, a) => v - record.centre[a])) : 0);
        const mine = free.filter((record) => record.area === body.area).sort((a, b) => far(a) - far(b))[0];
        if (mine) free.splice(free.indexOf(mine), 1);
    }
    const pairs = [];
    for (const [k, brep] of finals) {
        if (shown.get(k)) continue;
        const area = surfaceArea(brep.triangles);
        const centre = centreOfMass(brep.triangles);
        const box = boxOf(brep.triangles);
        const reach = Math.max(0.1, across(brep.triangles) * 0.1);
        free.forEach((record, j) => {
            const off = Math.abs(record.area - area) / record.area;
            if (off > 0.05 || !record.centre) return;
            const far = centre ? Math.hypot(...centre.map((v, a) => v - record.centre[a])) : 0;
            // (A sheet has no volume to have a centre of, but is around its own.)
            if (far > reach || record.centre.some((v, a) => v < box[a] - reach || v > box[a + 3] + reach)) return;
            pairs.push([far / reach + off * 10, k, j]);
        });
    }
    const names = new Map();
    const taken = new Set();
    for (const [, k, j] of pairs.sort((a, b) => a[0] - b[0])) {
        if (names.has(k) || taken.has(j)) continue;
        names.set(k, { name: nameOf(free[j]), record: free[j] });
        taken.add(j);
    }
    if (own) {
        const left = free.filter((_, j) => !taken.has(j)).map((record) => records.indexOf(record));
        let before = -1;
        for (const k of [...finals.keys()].sort((a, b) => a - b)) {
            if (names.has(k)) { before = records.indexOf(names.get(k).record); continue; }
            if (shown.get(k)) continue;
            const at = left.find((j) => j > before);
            if (at === undefined) break;
            names.set(k, { name: nameOf(records[at]), record: null });
            before = at;
        }
    }
    return names;
}

const placePoint = (p, m) => [0, 1, 2].map((a) => m[a] * p[0] + m[a + 4] * p[1] + m[a + 8] * p[2] + m[a + 12]);

// How far it is from one corner of some triangles' box to the other.
function across(triangles) {
    const box = boxOf(triangles);
    return box ? Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]) : 0;
}

// Per-vertex colours where any face has an appearance of its own, else null.
function facesPainted(brep, triangles, faceColour, colour) {
    const own = (brep.faceMaterials || []).map((id) => faceColour(id));
    if (!own.some(Boolean)) return null;
    const colors = new Float32Array(triangles.length);
    const base = colour || [0.63, 0.63, 0.63];
    own.forEach((rgb, k) => {
        const from = brep.faceStarts[k] * 9;
        const to = k + 1 < own.length ? brep.faceStarts[k + 1] * 9 : colors.length;
        for (let v = from; v < to; v += 3) colors.set(rgb || base, v);
    });
    return colors;
}

// A body's one colour: its own, or the colour most of its faces have. Every
// step asks for the finished bodies', so what was counted is kept.
const mostly = new WeakMap();
function colorOf(body) {
    if (body.color) return body.color;
    const colors = body.colors;
    if (!colors?.length) return null;
    if (!mostly.has(colors)) mostly.set(colors, mostCommon(colors));
    return [...mostly.get(colors)];
}

function mostCommon(colors) {
    const counts = new Map();
    let best = null;
    // A run of corners at a time, since a face's are all alike.
    for (let k = 0; k < colors.length;) {
        const from = k;
        do k += 3; while (k < colors.length && colors[k] === colors[from] && colors[k + 1] === colors[from + 1] && colors[k + 2] === colors[from + 2]);
        const key = `${colors[from]},${colors[from + 1]},${colors[from + 2]}`;
        const n = (counts.get(key) || 0) + (k - from) / 3;
        counts.set(key, n);
        if (!best || n > counts.get(best)) best = key;
    }
    return best.split(',').map(Number);
}

function sameMesh(a, b) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
    return true;
}

// The box round some triangles: [x0, y0, z0, x1, y1, z1].
export function boxOf(triangles) {
    if (!triangles?.length) return null;
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let k = 0; k < triangles.length; k += 3) {
        for (let a = 0; a < 3; a++) {
            box[a] = Math.min(box[a], triangles[k + a]);
            box[a + 3] = Math.max(box[a + 3], triangles[k + a]);
        }
    }
    return box;
}
