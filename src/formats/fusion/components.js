// The components of a design with more than one, and what each holds.

import { findAscii, findUtf16, isTag, readString, tagsIn, utf16 } from './bytes.js';
import { readIdList } from './names.js';

// The design's components and their occurrences. "ComponentsRoot" lists the
// component ids in creation order (the root first), so an unrenamed one is
// "Component" and its place in that list. A component's record (tag 457) has
// its id 7 bytes in and, when renamed, its name 612 bytes in; the section
// of the segment from there to the next one holds its timeline. An
// occurrence's record (tag 478) has its own id 7 bytes in, its component's
// 25 bytes in, then its placement as row-major doubles. Soon after a
// component's record, a record tagged 471 lists its bodies (count 30 bytes in).
export function readComponents(segment) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    let at = findAscii(segment, 'ComponentsRoot');
    at = at >= 0 ? findAscii(segment, 'ComponentsRoot', at + 1) : -1;
    if (at < 0) return null;
    at += 14;
    const count = view.getUint32(at, true);
    if (!count || count > 10000) return null;
    const order = Array.from({ length: count }, (_, k) => view.getUint32(at + 5 + k * 11, true));
    const components = new Map(order.map((id, k) => [id, { id, name: k ? `Component${k}` : null, section: -1, bodies: null, sketches: null }]));
    const occurrences = new Map();
    // Newer files number their record classes differently; there, the
    // component's class is the one whose records start with the ids the
    // list above gives.
    // (A few other records happen to start with one of those ids, most often
    // the root's, which is a small number.)
    const counts = new Map();
    for (const i of tagsIn(segment)) {
        if (i + 700 >= segment.length || !components.has(view.getUint32(i + 7, true))) continue;
        const digits = String.fromCharCode(segment[i + 4], segment[i + 5], segment[i + 6]);
        const entry = counts.get(digits) || { ids: new Set(), named: 0 };
        entry.ids.add(view.getUint32(i + 7, true));
        if (readString(view, i + 612)?.text) entry.named++;
        counts.set(digits, entry);
    }
    let best = null;
    for (const [digits, entry] of counts) {
        if (!best || entry.ids.size > best[1].ids.size || (entry.ids.size === best[1].ids.size && entry.named > best[1].named)) best = [digits, entry];
    }
    const known = Boolean(best) && counts.get('457')?.ids.size === best[1].ids.size;
    const componentTag = known || !best ? '457' : best[0];
    for (let i = 0; i + 700 < segment.length; i++) {
        if (isTag(segment, i, componentTag)) {
            const component = components.get(view.getUint32(i + 7, true));
            if (!component || component.section >= 0) continue;
            component.section = i;
            // Each component keeps its exact shapes (and their history) in a
            // B-rep file of its own, which its record names.
            const from = findUtf16(segment, 'BREP.', i, i + 2400);
            const brep = from >= 0 ? utf16.decode(segment.subarray(from, from + 92)).match(/^BREP\.[0-9a-f-]{36}\.smbh?/) : null;
            if (brep) component.brep = brep[0];
            const name = readString(view, i + 612);
            if (name && name.text && /^[\p{L}\p{N}\p{P}\p{Zs}\p{S}]+$/u.test(name.text) && !/^\d{4}-\d\d-\d\d/.test(name.text)) component.name = name.text;
        } else if (isTag(segment, i, '478')) {
            const id = view.getUint32(i + 7, true);
            const component = view.getUint32(i + 25, true);
            if (!components.has(component) || occurrences.has(id)) continue;
            const offsets = [];
            for (let k = i + 100; k + 128 < Math.min(segment.length, i + 1200); k++) {
                const m = Array.from({ length: 16 }, (_, j) => view.getFloat64(k + j * 8, true));
                if (m[12] || m[13] || m[14] || m[15] !== 1) continue;
                if ([0, 4, 8].some((r) => Math.abs(Math.hypot(m[r], m[r + 1], m[r + 2]) - 1) > 1e-6)) continue;
                offsets.push([m[3], m[7], m[11]]);
                k += 127;
            }
            occurrences.set(id, { component, offsets });
        }
    }
    // A component's record gives the id of the one that names its B-rep file.
    const shapes = readShapes(segment);
    const starts = [...components.values()].map((component) => component.section).filter((from) => from >= 0).sort((a, b) => a - b);
    const numbered = new Map();
    for (const component of components.values()) {
        if (component.section < 0) continue;
        const end = Math.min(starts.find((from) => from > component.section) ?? segment.length, component.section + 6000) - 8;
        for (let k = component.section + 100; k < end && !numbered.has(component); k++) {
            const shape = segment[k - 1] === 1 && !view.getUint32(k + 4, true) && shapes.get(view.getUint32(k, true));
            if (shape) numbered.set(component, shape.name);
        }
    }
    if (numbered.size) for (const component of components.values()) component.brep = numbered.get(component);
    // A component whose record doesn't name its B-rep file (one brought in
    // from another design) has it named further on: the first such file
    // with history after its record that no other component has.
    const claimed = new Set([...components.values()].map((c) => c.brep).filter(Boolean));
    let named = null;
    // (Looked for once, not for each component.)
    const withHistory = () => {
        named = [];
        for (let from = 0, at; (at = findUtf16(segment, 'BREP.', from, segment.length)) >= 0; from = at + 10) {
            const name = utf16.decode(segment.subarray(at, at + 92)).match(/^BREP\.[0-9a-f-]{36}\.smbh/)?.[0];
            if (name) named.push({ at, name });
        }
        return named;
    };
    for (const component of components.values()) {
        if (numbered.size || component.brep || component.section < 0) continue;
        const next = (named || withHistory()).find(({ at, name }) => at >= component.section && !claimed.has(name));
        if (!next) continue;
        component.brep = next.name;
        claimed.add(next.name);
    }
    for (const component of components.values()) {
        // Only the older numbering says which records list a component's
        // bodies and sketches.
        if (component.section < 0 || !known) continue;
        for (let i = component.section; i + 40 < Math.min(segment.length, component.section + 2000); i++) {
            if (!isTag(segment, i, '471') || !view.getUint32(i + 7, true)) continue;
            component.bodies = readIdList(segment, view, i + 30);
            break;
        }
        // And one tagged 393 lists its sketches (count 78 bytes in).
        for (let i = component.section; i + 90 < Math.min(segment.length, component.section + 4000); i++) {
            if (!isTag(segment, i, '393')) continue;
            component.sketches = readIdList(segment, view, i + 78);
            break;
        }
    }
    const rootAt = findAscii(segment, 'rootInstance');
    return { components, occurrences, root: rootAt >= 12 ? view.getUint32(rootAt - 12, true) : null, rootComponent: order[0] };
}

// How far into a B-rep file's record its first body is, one every 16 bytes,
// each after the number that the file knows it by. Newer files count them just
// before the first of those.
const BODIES = 44;
const COUNTED = 21;
function countedBodies(segment, view, start, end) {
    const count = view.getUint32(start + COUNTED, true);
    const first = start + COUNTED + 4;
    if (!count || first + count * 16 > end) return null;
    const pairs = [];
    for (let k = first; k < first + count * 16; k += 16) {
        if (view.getUint32(k + 4, true) || view.getUint32(k + 12, true) || !view.getUint32(k + 8, true)) return null;
        pairs.push([view.getUint32(k, true), view.getUint32(k + 8, true)]);
    }
    return pairs;
}

// The B-rep files by the id of the record that names each, with the ids of the
// bodies in it, also by the numbers it knows them by (`keys`). A component's
// own record gives that id.
export function readShapes(segment) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const shapes = new Map();
    for (let from = 0; ;) {
        const at = findUtf16(segment, 'BREP.', from, segment.length);
        if (at < 0) return shapes;
        from = at + 10;
        const name = utf16.decode(segment.subarray(at, at + 92)).match(/^BREP\.[0-9a-f-]{36}\.smbh?/)?.[0];
        if (!name) continue;
        // The record starts before the name, further for more bodies.
        for (let start = at - 20; start > Math.max(0, at - 8192); start--) {
            if (!isTag(segment, start)) continue;
            let pairs = countedBodies(segment, view, start, at);
            if (!pairs) {
                pairs = [];
                for (let k = start + BODIES; k + 4 < at - 12 && segment[k - 1] <= 1; k += 16) pairs.push([view.getUint32(k - 8, true), view.getUint32(k, true)]);
            }
            shapes.set(view.getUint32(start + 7, true), { name, bodies: pairs.map(([, body]) => body), keys: new Map(pairs) });
            break;
        }
    }
}

// Regroups the drawn content by the design's components: the root first
// (whatever its occurrence or none placed), then one entry per occurrence,
// named after its component. The scene numbers some occurrences differently
// from the design, so those are matched by where they are placed.
export function nameComponents(drawn, design) {
    const root = { bodies: [], sketches: [], planes: [], name: null, component: design.components.values().next().value, matrix: null };
    const others = new Map();
    for (const group of drawn) {
        if (group.instance === null || group.instance === design.root || (group.componentId !== undefined && group.componentId === design.rootComponent)) {
            root.bodies.push(...group.bodies);
            root.sketches.push(...group.sketches);
            root.planes.push(...group.planes);
            continue;
        }
        let occurrence = design.occurrences.get(group.instance);
        if (!occurrence) {
            const near = (t) => t.every((v, a) => Math.abs(v - group.offset[a]) < 1e-3);
            occurrence = [...design.occurrences.values()].find((o) => o.offsets.some(near));
        }
        // The scene names the component itself where the design's own
        // occurrence records don't say.
        const component = (occurrence ? design.components.get(occurrence.component) : null)
            || (group.componentId !== undefined ? design.components.get(group.componentId) : null) || null;
        let entry = others.get(group.instance);
        if (!entry) {
            entry = { bodies: [], sketches: [], planes: [], name: component?.name || null, component, matrix: group.matrix || null,
                off: Boolean(group.off), instance: group.instance, parentInstance: group.parentInstance ?? null };
            others.set(group.instance, entry);
        }
        entry.bodies.push(...group.bodies);
        entry.sketches.push(...group.sketches);
        entry.planes.push(...group.planes);
    }
    // Each occurrence inside another goes after it, and says which it is in
    // (by place in the list); the root's own hold none.
    const list = [...others.values()];
    const ordered = [];
    const visit = (entry, depth) => {
        if (ordered.includes(entry) || depth > 32) return;
        const parent = list.find((other) => other !== entry && other.instance === entry.parentInstance);
        if (parent) visit(parent, depth + 1);
        ordered.push(entry);
    };
    list.forEach((entry) => visit(entry, 0));
    const all = [root, ...ordered];
    for (const entry of ordered) {
        const parent = ordered.find((other) => other !== entry && other.instance === entry.parentInstance);
        entry.parent = parent ? all.indexOf(parent) : null;
    }
    return all;
}

// Names each component's sketches from its own list of sketch ids. A sketch
// feature's target is an id allocated just after its sketch's, so a listed
// sketch is named by the feature with the next target up. Only when the
// list and the drawn sketches agree in number.
export function nameComponentSketches(components, features) {
    const sketches = features.filter((f) => f.sketch && SKETCH.test(f.name.replace(/\d+$/, '')))
        .sort((a, b) => a.target - b.target);
    for (const component of components) {
        const ids = component.component?.sketches;
        if (!ids || ids.length !== component.sketches.length) continue;
        const names = ids.map((id) => sketches.find((f) => f.target > id));
        if (names.some((f) => !f || f.target - ids[names.indexOf(f)] > 64)) continue;
        component.sketches.forEach((sketch, k) => { sketch.name = names[k].name; });
    }
}

// A sketch feature's name, in the languages Fusion ships in.
export const SKETCH = /sketch|schizzo|skizze|esquisse|croquis|boceto|esbo|szkic/i;
