// The timeline and its parameters, from the design segment.

import { isTag, tagsIn, utf16 } from './bytes.js';

// A feature record: i32 own id, its name, its number, a run of zeros, a 1,
// then (11 bytes on) the id of the feature before it, the version of Fusion's
// format it was last saved with (0xfc, 0x101, 0x104, ...), 8 bytes, a version
// again (mostly the same) and a 1. A design worked on for long has steps of
// several versions. Sketches carry -1 for both ids and sit outside that chain.
// `sections` is where the segment turns to each component but the root.
export function readTimeline(segment, sections = []) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const features = [];
    for (let i = 4; i + 80 < segment.length; i++) {
        const length = segment[i];
        if (!length || length > 48 || segment[i + 1] || segment[i + 2] || segment[i + 3]) continue;
        let q = i + 4 + length * 2;
        if (q + 60 > segment.length) continue;
        const number = view.getUint32(q, true);
        if (number > 100000) continue;
        q += 4;
        let zeros = 0;
        while (zeros < 20 && segment[q + zeros] === 0) zeros++;
        if (zeros < 12 || zeros > 18 || segment[q + zeros] !== 1) continue;
        q += zeros + 1;
        // Some features (a combine, a joint, ...) carry ten more bytes
        // before the id of the one before them: a 1, then a u32.
        const shift = segment[q + 10] === 1 ? 10 : 0;
        const version = view.getUint32(q + 15 + shift, true);
        if (!isVersion(version) || !isVersion(view.getUint32(q + 27 + shift, true)) || segment[q + 31 + shift] !== 1) continue;
        const name = utf16.decode(segment.subarray(i + 4, i + 4 + length * 2));
        if (/[\u0000-\u001f]/.test(name)) continue;
        features.push({
            version,
            id: view.getInt32(i - 4, true),
            previous: view.getInt32(q + 11 + shift, true),
            name: `${name}${number || ''}`,
            sketch: view.getInt32(i - 4, true) === -1,
            // What the feature made: for a sketch, an id just past the
            // sketch's own, so sketches sort into creation order by it.
            target: view.getUint32(q, true),
            at: i,
            parameters: [],
            operation: readOperation(segment, view, i),
        });
        i = q;
    }
    // A sketch that came in with a pasted component belongs to that component,
    // not to the design's timeline. It keeps the version it was made with, so
    // it is one in a component that is older than anything else done here.
    const oldest = Math.min(...features.filter((feature) => !feature.sketch).map((feature) => feature.version));
    for (const feature of features) {
        feature.copied = feature.sketch && feature.version < oldest && Number.isFinite(oldest) && sections.some((at) => at >= 0 && at < feature.at);
    }
    // File order is nearly the timeline's order; features moved after the
    // fact are not, so lay the chained ones out by their chain, in the slots
    // that chain's features held, and leave each sketch where it was
    // written. An assembly has a chain for each component's own history.
    const chained = features.filter((feature) => !feature.sketch);
    const ids = new Set(chained.map((feature) => feature.id));
    const used = new Set();
    const placed = new Map();
    for (const head of chained.filter((f) => !ids.has(f.previous))) {
        if (used.has(head)) continue;
        const chain = [];
        for (let feature = head; feature && !used.has(feature);) {
            chain.push(feature);
            used.add(feature);
            feature = chained.find((f) => !used.has(f) && f.previous === feature.id);
        }
        const slots = chain.map((feature) => chained.indexOf(feature)).sort((a, b) => a - b);
        chain.forEach((feature, k) => placed.set(slots[k], feature));
    }
    if (placed.size !== chained.length) return features;
    let next = 0;
    return features.map((feature) => (feature.sketch ? feature : placed.get(next++)));
}

// The timeline as the design lists it: a record whose u32 at 32 counts the ids
// of the steps' records, in order, which start at 36 with one every eleven
// bytes. Of the lists laid out like that, it is the one most made of steps.
const LISTED = 36;
const EVERY = 11;
// How far into its record a step's name can be.
const NAMED = 4000;

function readOrder(segment, view, owners) {
    let best = null;
    let most = 0;
    for (const i of tagsIn(segment)) {
        if (i + LISTED + EVERY > segment.length || segment[i + LISTED] !== 1) continue;
        const count = view.getUint32(i + LISTED - 4, true);
        if (!count || i + LISTED + EVERY * count > segment.length) continue;
        const ids = [];
        for (let k = i + LISTED; ids.length < count; k += EVERY) {
            if (segment[k] !== 1 || view.getUint32(k + 5, true) || segment[k + 9] || segment[k + 10]) break;
            ids.push(view.getUint32(k + 1, true));
        }
        if (ids.length !== count) continue;
        const steps = ids.filter((id) => owners.has(id)).length;
        if (steps * 2 < count || steps ** 2 / count <= most) continue;
        best = ids;
        most = steps ** 2 / count;
    }
    return best;
}

// Whether the record at `at` is a group of steps, which the timeline lists too,
// before them: how many, some 30 bytes in, and their ids, one every eleven
// bytes. (What is only part of another step isn't listed.)
function isGroup(segment, view, at, listed) {
    for (let from = at + 24; at !== undefined && from <= at + 34; from++) {
        const count = view.getUint32(from, true);
        if (!count || count > 5000 || from + 4 + EVERY * count > segment.length) continue;
        const ids = [];
        for (let k = from + 4; ids.length < count && segment[k] === 1 && !view.getUint32(k + 5, true); k += EVERY) ids.push(view.getUint32(k + 1, true));
        if (ids.length === count && ids.some((id) => listed.has(id))) return true;
    }
    return false;
}

// The command a step with no name was made with, as the first words in its
// record: "RemoveBody", then "RemoveBody-Body15" for what it was used on.
function commandOf(segment, view, record) {
    let command = null;
    for (let k = record + 20; k + 8 < Math.min(segment.length, record + (command ? 700 : 400)); k++) {
        const length = view.getUint32(k, true);
        if (length < 4 || length > 60 || segment[k + 5]) continue;
        const text = utf16.decode(segment.subarray(k + 4, k + 4 + length * 2));
        if (!/^[\x20-\x7e]+$/.test(text)) continue;
        if (command) return text.startsWith(`${command}-`) ? text : command;
        if (/^[A-Z][A-Za-z]+$/.test(text)) command = text;
        k += 3 + length * 2;
    }
    return command;
}

// The id of the record a feature is in: the last to start before it.
function recordOf(segment, view, at) {
    for (let k = at - 4; k >= Math.max(0, at - 6000); k--) if (isTag(segment, k)) return view.getUint32(k + 7, true);
    return null;
}

// The features in the timeline's own order, or null where the design has no
// list of it. A step the design gives no name is one that puts components in:
// a new one, or copies. Features the list leaves out are parts of other steps
// (the base feature in a paste), which Fusion doesn't show either.
//
// Ids are given out in turn, and a component's occurrence gets its own just
// before the step that makes it: `makes` is whose ids a step's list goes from
// and to.
export function inOrder(segment, features) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const owners = new Map();
    for (const feature of features) {
        const id = recordOf(segment, view, feature.at);
        if (id !== null && !owners.has(id)) owners.set(id, feature);
    }
    const ids = readOrder(segment, view, owners);
    if (!ids) return null;
    // Where the steps' records start.
    const listed = new Set(ids);
    const starts = new Map();
    for (const i of tagsIn(segment)) {
        if (i + 40 > segment.length) break;
        const id = view.getUint32(i + 7, true);
        if (listed.has(id) && !starts.has(id)) starts.set(id, i);
    }
    const inTurn = [...starts.values()].sort((a, b) => a - b);
    const before = new Map();
    [...ids].sort((a, b) => a - b).forEach((id, k, all) => before.set(id, all[k - 1] ?? 0));
    // A name can come after something else in the step's record.
    const used = new Set(ids.map((id) => owners.get(id)));
    const inside = features.filter((feature) => !used.has(feature));
    return ids.filter((id) => owners.has(id) || !isGroup(segment, view, starts.get(id), listed)).map((id) => {
        const record = starts.get(id) ?? null;
        const step = owners.get(id) || { record, command: record === null ? null : commandOf(segment, view, record), inside: record === null ? null : inside.find((feature) => feature.at > record && feature.at < Math.min(record + NAMED, inTurn.find((at) => at > record) ?? Infinity)) || null, id: -1, previous: -1, name: null, at: null, sketch: false, parameters: [], operation: null };
        step.makes = [before.get(id), id];
        return step;
    });
}

const isVersion = (value) => value >= 0x80 && value < 0x200;

// A feature's record starts with a class tag (u32 3, then three digits) and
// its id. In an extrude's, the u32 13 bytes after that (23 when it starts
// from an offset) is the operation the dialog shows: 1 joins, 2 cuts, 4 makes a new body. 3 and 5 follow
// Fusion's order (intersect, new component) but haven't been seen in a
// file. Other features store something else there, so the viewer reads it
// only for extrudes.
const OPERATIONS = { 1: 'Join', 2: 'Cut', 3: 'Intersect', 4: 'New Body', 5: 'New Component' };

function readOperation(segment, view, at) {
    const digit = (k) => segment[k] >= 48 && segment[k] <= 57;
    for (let k = at - 4; k > Math.max(0, at - 600); k--) {
        if (segment[k] !== 3 || segment[k + 1] || segment[k + 2] || segment[k + 3] || !digit(k + 4) || !digit(k + 5) || !digit(k + 6)) continue;
        if (k + 42 > segment.length || segment[k + 20] !== 1) return null;
        // A start offset adds a flag and the id of what it is measured from.
        return OPERATIONS[view.getUint32(segment[k + 25] === 1 ? k + 38 : k + 28, true)] || null;
    }
    return null;
}

// ---------- parameters ----------

function readText(view, bytes, at) {
    if (at + 4 > bytes.length) return null;
    const length = view.getUint32(at, true);
    if (length > 80 || at + 4 + length * 2 > bytes.length) return null;
    const text = utf16.decode(bytes.subarray(at + 4, at + 4 + length * 2));
    if (/[\u0000-\u001f\ufffd]/.test(text)) return null;
    return { text, end: at + 4 + length * 2 };
}

// A parameter: its expression ("4.1 in"), a run of zero bytes, its role in
// the feature ("AlongDistance", "Linear Dimension-2"), an empty string, its
// unit, its name ("d15"), then its value in Fusion's internal units.
export function readParameters(segment) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const found = [];
    for (let i = 0; i + 40 < segment.length; i++) {
        const length = segment[i];
        if (!length || length > 60 || segment[i + 1] || segment[i + 2] || segment[i + 3] || segment[i + 5]) continue;
        const expression = readText(view, segment, i);
        // A number with its unit, or a sketch text's quoted string.
        // A text's is followed by a 1 before the zeros.
        const quoted = expression && /^'[^']*'$/.test(expression.text);
        if (!expression || !(quoted || /\d/.test(expression.text))) continue;
        const after = expression.end + (quoted && segment[expression.end] === 1 ? 1 : 0);
        let zeros = 0;
        while (zeros < 20 && segment[after + zeros] === 0) zeros++;
        if (zeros < 8 || zeros > 16) continue;
        const role = readText(view, segment, after + zeros);
        if (!role || !/^[A-Za-z][A-Za-z0-9 _-]*$/.test(role.text)) continue;
        const blank = readText(view, segment, role.end);
        const unit = blank && readText(view, segment, blank.end);
        const name = unit && readText(view, segment, unit.end);
        if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name.text) || name.end + 8 > segment.length) continue;
        found.push({ at: i, expression: expression.text, role: role.text, unit: unit.text, name: name.text });
        i = name.end + 7;
    }
    readOwners(segment, view, found);
    return found;
}

// The expression is so far into a record of its own, which links back to the
// parameter's. That one starts its list of links (how many, then a 1 and an id
// each) with the step it belongs to, and links to the expression too.
const EXPRESSION = 50;
const PARAMETER = 39;
const LINKS = 20;

// Says of each parameter which step's record it names, where that can be read.
function readOwners(segment, view, parameters) {
    const linkAt = (at) => (segment[at] === 1 && at + 9 <= segment.length && !view.getUint32(at + 5, true) ? view.getUint32(at + 1, true) : null);
    const wanted = new Map();
    for (const parameter of parameters) {
        const record = parameter.at - EXPRESSION;
        const id = record >= 0 && isTag(segment, record) ? linkAt(record + PARAMETER) : null;
        if (id === null) continue;
        if (!wanted.has(id)) wanted.set(id, []);
        wanted.get(id).push({ parameter, expression: view.getUint32(record + 7, true) });
    }
    for (const at of tagsIn(segment)) {
        if (at + LINKS + 13 > segment.length) break;
        const waiting = wanted.get(view.getUint32(at + 7, true));
        if (!waiting || view.getUint32(at + LINKS, true) !== 1) continue;
        const step = linkAt(at + LINKS + 4);
        if (step === null) continue;
        // Its value and a few flags come between the two links.
        for (const { parameter, expression } of waiting) {
            for (let k = at + LINKS + 15; k < at + 80 && parameter.step === undefined; k++) if (linkAt(k) === expression) parameter.step = step;
        }
    }
}

// Gives each step its parameters, by the step's record that they name. One
// whose step isn't on the timeline (it is part of another, or came in with a
// pasted component) is left out.
//
// A parameter that names none goes by its place in the file. A sketch's
// dimensions, patterns and text can be written after later features (they were
// added afterwards), so they go to the last sketch before them; every other
// parameter goes to the last feature before it.
export function attachParameters(segment, timeline, parameters) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const owners = new Map();
    for (const step of timeline) {
        const own = step.record ?? null;
        const id = step.at !== null ? recordOf(segment, view, step.at) : own !== null ? view.getUint32(own + 7, true) : null;
        if (id !== null && !owners.has(id)) owners.set(id, step);
    }
    const inFileOrder = timeline.filter((step) => step.at !== null).sort((a, b) => a.at - b.at);
    for (const parameter of parameters) {
        if (parameter.step !== undefined) {
            owners.get(parameter.step)?.parameters.push(parameter);
            continue;
        }
        const sketchy = /Dimension|^[RC]-Pattern\d|^Text\d/.test(parameter.role);
        let owner = null;
        for (const feature of inFileOrder) {
            if (feature.at > parameter.at) break;
            if (feature.sketch === sketchy) owner = feature;
        }
        if (owner) owner.parameters.push(parameter);
    }
}
