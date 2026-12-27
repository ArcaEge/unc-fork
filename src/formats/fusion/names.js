// What the design calls its bodies and sketches, and what it records about
// each body.

import { findAscii, findLabels, isTag, lookIdAt, readString, utf16 } from './bytes.js';
import { SKETCH } from './components.js';

export function surfaceArea(triangles) {
    let area = 0;
    for (let i = 0; i < triangles.length; i += 9) {
        const ux = triangles[i + 3] - triangles[i], uy = triangles[i + 4] - triangles[i + 1], uz = triangles[i + 5] - triangles[i + 2];
        const vx = triangles[i + 6] - triangles[i], vy = triangles[i + 7] - triangles[i + 1], vz = triangles[i + 8] - triangles[i + 2];
        area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    }
    return area;
}

// A list of ids: a u32 count, then a flag byte (1) and a u64 id each.
export function readIdList(segment, view, at) {
    const count = view.getUint32(at, true);
    if (count > 10000 || at + 4 + count * 11 > segment.length) return null;
    const ids = [];
    for (let k = 0; k < count; k++) {
        if (segment[at + 4 + k * 11] !== 1) return null;
        ids.push(view.getUint32(at + 5 + k * 11, true));
    }
    return ids;
}

// Each wanted body's number and surface area. A body's record is a class
// tag (u32 3 and three digits) with its id, then, within a little way, its
// string id ("0_" or "1_" and the id), its area, and a GUID; the u32 16 bytes past
// the GUID is the number Fusion names the body by ("Body3"). Fusion counts
// per component and keeps a body's number when it moves to another one.
export function readBodies(segment, ids) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const wanted = new Set(ids);
    const found = new Map();
    // Found by their underscore, which is 6 bytes into the string.
    for (let under = segment.indexOf(0x5f, 126); under >= 0 && found.size < wanted.size; under = segment.indexOf(0x5f, under + 1)) {
        const i = under - 6;
        if (i + 40 >= segment.length) break;
        const length = segment[i];
        if (length < 3 || length > 20 || segment[i + 1] || segment[i + 2] || segment[i + 3]) continue;
        if (segment[i + 4] < 0x30 || segment[i + 4] > 0x39 || segment[i + 5] || segment[i + 7]) continue;
        let id = 0;
        for (let k = 2; k < length; k++) {
            const digit = segment[i + 4 + k * 2] - 0x30;
            if (digit < 0 || digit > 9 || segment[i + 5 + k * 2]) { id = -1; break; }
            id = id * 10 + digit;
        }
        if (!wanted.has(id) || found.has(id)) continue;
        let tag = i;
        while (tag > i - 120 && !(isTag(segment, tag) && view.getUint32(tag + 7, true) === id)) tag--;
        if (tag <= i - 120) continue;
        const end = i + 4 + length * 2;
        let number = null;
        let look = {};
        for (let q = end + 12; q + 4 + 72 + 20 < Math.min(segment.length, i + 600); q++) {
            if (view.getUint32(q, true) !== 36 || !readString(view, q)?.text.match(/^[0-9a-f-]{36}$/i)) continue;
            const value = view.getUint32(q + 4 + 72 + 16, true);
            if (value >= 1 && value <= 100000) number = value;
            look = lookAfter(segment, view, q + 4 + 72);
            break;
        }
        // The area is followed by a zero and the body's centre of mass, then
        // (from 48 bytes on) its moments of volume about the component's
        // origin, as Fusion's Properties work them out, in cm^5: Ixx, Iyy
        // and Izz, then the products of inertia for xy, xz and yz (with
        // their usual minus sign). Its volume comes 172 bytes after it.
        const at = end + 4;
        const area = view.getFloat64(at, true);
        const centre = [16, 24, 32].map((k) => view.getFloat64(at + k, true));
        const volume = at + 180 <= segment.length ? view.getFloat64(at + 172, true) : NaN;
        const record = { number, ...look, area, centre: centre.every(Number.isFinite) ? centre : null };
        if (Number.isFinite(volume) && volume > 0 && volume < 1e9 && area > 0) {
            record.volume = volume;
            const [ixx, iyy, izz, pxy, pxz, pyz] = [48, 56, 64, 72, 80, 88].map((k) => view.getFloat64(at + k, true));
            const c = record.centre;
            if (c && [ixx, iyy, izz, pxy, pxz, pyz].every(Number.isFinite) && ixx >= 0 && iyy >= 0 && izz >= 0) {
                // About the centre of mass (parallel axes), still volume only.
                record.inertia = {
                    xx: ixx - volume * (c[1] * c[1] + c[2] * c[2]),
                    yy: iyy - volume * (c[0] * c[0] + c[2] * c[2]),
                    zz: izz - volume * (c[0] * c[0] + c[1] * c[1]),
                    xy: -pxy - volume * c[0] * c[1],
                    xz: -pxz - volume * c[0] * c[2],
                    yz: -pyz - volume * c[1] * c[2],
                };
            }
        }
        found.set(id, record);
    }
    return found;
}

// What a body is made of and looks like, from its record: an entry for each
// face with an appearance of its own, then one for its physical material, then
// one for its appearance, which is the material's when it was given none. An
// entry is an id, its library's id, four bytes and what it is called there
// ("PrismMaterial-018", "Prism-256"). Gives the appearance's id and where that
// is, looking up to 900 bytes past an entry. Where nothing is called like a
// physical material, the first entry is taken for it.
const PHYSICAL = /^\w*Material\w*[-_]\d+$/;
export function bodyLook(segment, view, at) {
    let physical = false;
    let second = null;
    let count = 0;
    for (let q = at, end = at + 900; q < Math.min(segment.length - 80, end); q++) {
        const id = lookIdAt(segment, view, q);
        const library = id && lookIdAt(segment, view, id.end);
        if (!library || library.end + 8 > segment.length) continue;
        const look = { id: id.id, at: q };
        if (physical) return look;
        if (++count === 2) second = look;
        const length = view.getUint32(library.end + 4, true);
        const called = length <= 200 && library.end + 8 + length * 2 <= segment.length
            ? utf16.decode(segment.subarray(library.end + 8, library.end + 8 + length * 2)) : '';
        physical = PHYSICAL.test(called);
        q = library.end + 7;
        end = q + 900;
    }
    return second;
}

// The appearance a body's record gives it, and what it was renamed to, if it
// was: that name ends 28 bytes before the appearance's id.
function lookAfter(segment, view, at) {
    const look = bodyLook(segment, view, at);
    if (!look) return {};
    for (let from = look.at - 34; from > look.at - 160; from -= 2) {
        if (from + 4 + view.getUint32(from, true) * 2 !== look.at - 28) continue;
        const name = readString(view, from)?.text;
        if (name && !/^[0-9a-f-]{36}$/i.test(name) && /^[\p{L}\p{N}\p{P}\p{Zs}\p{S}]+$/u.test(name)) return { name, appearance: look.id };
    }
    return { appearance: look.id };
}

// What a body is called: as it was renamed, or as Fusion numbers it.
export const nameOf = (record) => record.name || `Body${record.number}`;

// The bodies with the given ids, in that order, numbered by the file or,
// failing that, by their place in the list.
export function bodyRecords(segment, ids, found = readBodies(segment, ids)) {
    return ids.map((id, k) => found.has(id) && { ...found.get(id), number: found.get(id).number ?? k + 1 }).filter(Boolean);
}

// The design's bodies in creation order, each with its surface area. The
// display meshes hold only the bodies still shown, so the area is what ties
// a drawn body back to its entry. The list follows the second "BodiesRoot".
export function readBodyRecords(segment) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    let at = findAscii(segment, 'BodiesRoot');
    at = at >= 0 ? findAscii(segment, 'BodiesRoot', at + 1) : -1;
    const ids = at < 0 ? null : readIdList(segment, view, at + 10);
    return ids ? bodyRecords(segment, ids) : [];
}

// A closed mesh's centre of mass, or null when it encloses no volume.
export function centreOfMass(triangles) {
    let volume = 0;
    const sum = [0, 0, 0];
    for (let i = 0; i < triangles.length; i += 9) {
        const [ax, ay, az, bx, by, bz, cx, cy, cz] = triangles.subarray(i, i + 9);
        const v = (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
        volume += v;
        sum[0] += v * (ax + bx + cx) / 4;
        sum[1] += v * (ay + by + cy) / 4;
        sum[2] += v * (az + bz + cz) / 4;
    }
    return Math.abs(volume) > 1e-9 ? sum.map((value) => value / volume) : null;
}

// Names the drawn bodies, and returns the names of the ones not drawn: those
// were hidden when the design was saved. A drawn body is its record when
// their areas agree and, among those, when their centres of mass do, so
// identical bodies side by side keep their own names. A record's centre is
// in its component's coordinates; `matrix` places it where the body is drawn.
// Where the records are every component's, a match must be within `reach` too.
export function nameBodies(components, records, matrix = null, reach = Infinity) {
    const unused = records.map((record) => {
        const c = record.centre;
        if (!c || !matrix) return record;
        const m = matrix;
        return { ...record, centre: [0, 1, 2].map((a) => m[a] * c[0] + m[a + 4] * c[1] + m[a + 8] * c[2] + m[a + 12]) };
    });
    for (const body of components.flatMap((component) => component.bodies)) {
        const area = surfaceArea(body.triangles);
        const centre = centreOfMass(body.triangles);
        const score = (record) => {
            const off = Math.abs(record.area - area) / Math.max(record.area, 1e-6);
            if (off > 0.01) return Infinity;
            const far = centre && record.centre ? Math.hypot(...centre.map((v, a) => v - record.centre[a])) : off;
            return far <= reach ? far : Infinity;
        };
        let match = -1;
        unused.forEach((record, k) => { if (score(record) < (match < 0 ? Infinity : score(unused[match]))) match = k; });
        if (match < 0) continue;
        body.name = nameOf(unused[match]);
        // Fusion's own surface area, exact where the mesh's is near, and
        // its own volume, centre of mass and moments.
        body.area = unused[match].area;
        if (unused[match].volume) body.volume = unused[match].volume;
        if (unused[match].centre) body.centreOfMass = unused[match].centre;
        if (unused[match].inertia && !matrix) body.inertia = unused[match].inertia;
        unused.splice(match, 1);
    }
    // A record with no surface at all is a body some later feature used up
    // (joined into another, say): Fusion lists it nowhere, so neither does
    // the preview. The rest were hidden when the design was saved.
    return unused.filter((record) => record.area > 0).map(nameOf);
}

// The root component's name: the first string after "arrangementsContainer"
// that isn't a material, a geometry file or an id.
export function readRootName(segment) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const marker = findLabels(segment.subarray(0, Math.min(segment.length, 65536)), new Set(['arrangementsContainer']))[0];
    if (!marker) return null;
    for (let i = marker.end; i + 4 < Math.min(segment.length, marker.end + 4000); i++) {
        const length = view.getUint32(i, true);
        if (!length || length > 80 || i + 4 + length * 2 > segment.length) continue;
        const text = utf16.decode(segment.subarray(i + 4, i + 4 + length * 2));
        if (/[^\p{L}\p{N}\p{P}\p{Zs}\p{S}]/u.test(text)) continue;
        if (/^(PrismMaterial|BREP\.|ProteinAsset)|^[0-9a-f-]{36}$/i.test(text)) { i += 3 + length * 2; continue; }
        return text;
    }
    return null;
}

// The design's up axis ('z', '-y', ...), as its modelling orientation and view
// cube have it, or null.
//
// Its named views are written one after another: top, front, right and home,
// each a camera followed by its name. The names are in the language Fusion ran
// in and their distance from the camera depends on its version, so the cameras
// are found by the field of view Fusion gives them, a double. After it, as
// doubles too, come the eye at 8 bytes, the target at 36 and the up vector at
// 60. The front view's up is the design's, and the top view looks down along it.
const FIELD_OF_VIEW = [0x0c, 0x26, 0xf7, 0xf8, 0x41, 0x44, 0xd9, 0x3f];
export function readUpAxis(segment) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const vector = (at) => [0, 8, 16].map((k) => view.getFloat64(at + k, true));
    let top = null;
    for (let i = segment.indexOf(FIELD_OF_VIEW[0]); i >= 0 && i + 84 <= segment.length; i = segment.indexOf(FIELD_OF_VIEW[0], i + 1)) {
        if (!FIELD_OF_VIEW.every((byte, k) => segment[i + k] === byte)) continue;
        const target = vector(i + 36);
        const camera = { at: i, back: axisOf(vector(i + 8).map((eye, k) => eye - target[k])), up: axisOf(vector(i + 60)) };
        if (top && i - top.at < 600 && camera.up && camera.up === top.back) return camera.up;
        top = camera;
    }
    return null;
}

// The axis a direction runs along ('x', '-x', 'y', ...), if it is one.
function axisOf(direction) {
    const length = Math.hypot(...direction);
    const k = direction.findIndex((value) => Math.abs(value) > 0.99 * length);
    return length && k >= 0 ? `${direction[k] < 0 ? '-' : ''}${'xyz'[k]}` : null;
}

// Sketches are named in the timeline. Their creation order is the order the
// scene draws them in, so the names fit only when the counts agree.
// Construction features (a plane, say) sit outside the chain as sketches do,
// so when the counts don't agree, only the ones named like sketches count.
export function nameSketches(components, timeline) {
    const sketches = components.flatMap((component) => component.sketches);
    let names = timeline.filter((feature) => feature.sketch).sort((a, b) => a.target - b.target);
    if (names.length !== sketches.length) names = names.filter((feature) => SKETCH.test(feature.name.replace(/\d+$/, '')));
    if (names.length !== sketches.length) return;
    sketches.forEach((sketch, k) => { sketch.name = names[k].name; });
}
