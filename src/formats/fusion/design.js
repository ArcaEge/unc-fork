// Reads one .f3d: its display data, names, timeline and materials, and
// the designs it links to.

import { copyBody, undo } from '../../core/copies.js';
import { multiply } from '../../core/matrices.js';
import { inTurns } from '../../core/pace.js';
import { listZip, unzipEntry } from '../../core/zip.js';
import { isUnpainted, paintBodies, readAppearances, readAssetNames } from './appearances.js';
import { designEntries, entryEnding, findUtf16 } from './bytes.js';
import { nameComponentSketches, nameComponents, readComponents } from './components.js';
import { describeFaces, drawHiddenBodies, readBreps } from './exact.js';
import { readDirectory } from './directory.js';
import { isBare, readFormBodies } from './forms.js';
import { exactEntry, findLooks, lookOf, readHistoryOf } from './history.js';
import { joinComponents, readJoints } from './joints.js';
import { bodyRecords, nameBodies, nameSketches, readBodies, readBodyRecords, readRootName, readUpAxis } from './names.js';
import { copyGroup, placeComponent, sceneIn } from './scene.js';
import { drawExact, PLACE, readInside, readLinks, readOccurrences, readOff, rigidAt, sorted } from './undrawn.js';
import { attachParameters, inOrder, readParameters, readTimeline } from './timeline.js';

const utf8 = new TextDecoder();

// A function that reads histories, once however many ask, with how many bytes
// they unpack to and `forget`, for when the crew that read them has stopped.
function once(read, entries) {
    let reading = null;
    const ask = (crew) => (reading ||= read(crew).catch((error) => { reading = null; throw error; }));
    ask.size = entries.reduce((sum, entry) => sum + (entry?.size || 0), 0);
    ask.forget = () => { reading = null; };
    return ask;
}

// The design segment. (One first made in an older Fusion is just "Design1".)
const segmentIn = (entries) => entryEnding(entries, 'FusionDesignSegmentType1/BulkStream.dat') || entryEnding(entries, 'Design1/BulkStream.dat');

const directoryIn = (entries) => entryEnding(entries, 'FusionDesignSegmentType1/MetaStream.dat') || entryEnding(entries, 'Design1/MetaStream.dat');

// Does `jobs`, a few at once, in order. Gives a promise for each.
const READ_AT_ONCE = 4;
function fewAtOnce(jobs, most) {
    const settle = [];
    const results = jobs.map(() => new Promise((resolve, reject) => settle.push({ resolve, reject })));
    let next = 0;
    const run = async () => {
        while (next < jobs.length) {
            const k = next++;
            await jobs[k]().then(settle[k].resolve, settle[k].reject);
        }
    };
    for (let k = 0; k < most; k++) run();
    return results;
}

// `at` is told how far it is, from 0 to 1, and gives the page a turn. `mesher`
// is brepMesher's, one for all the designs in a file.
export async function readDesign(bytes, at = async () => {}, mesher = undefined) {
    const entries = designEntries(listZip(bytes));
    const world = entryEnding(entries, 'OGS/DefaultScene/world');
    const stream = entryEnding(entries, 'OGS/DefaultScene/stream_mesh_000');
    const packed = entryEnding(entries, 'OGS/DefaultScene/Fusion_mesh_000');
    const segment = segmentIn(entries);
    let exactFaces = null;
    let brepHistory = null;
    let componentHistories = null;
    let componentSections = null;
    // Only a design with a form in it has these files, and only there does the
    // scene need the rest to say what isn't shown.
    const sculpted = Boolean(world && stream && segment) && [...entries.keys()].some((name) => name.endsWith('.tsm'));
    let bulk = sculpted ? await unzipEntry(segment) : null;
    const listed = sculpted && directoryIn(entries);
    const classes = listed ? readDirectory(await unzipEntry(listed), bulk) : null;
    const unseen = sculpted ? readFormBodies(bulk, classes) : null;
    const readScene = async (without) => inTurns(sceneIn(await unzipEntry(world), await unzipEntry(stream), packed ? await unzipEntry(packed) : null, without), (part) => at(0.4 * part));
    let components = world && stream ? await readScene(unseen) : null;
    // With nothing else to see, they are shown all the same.
    if (unseen?.size && !components.some((component) => component.bodies.length)) components = await readScene(null);
    let linkPlaces = components?.links || [];
    const undrawn = !components;
    // Without a scene most of the time goes to the exact shapes.
    const told = undrawn ? (part) => at((part - 0.4) * 0.3) : at;
    bulk ||= segment ? await unzipEntry(segment) : null;
    await told(0.45);
    // The colour of a face given its own appearance, by the material id its
    // B-rep tags it with; set once the appearances are read.
    const looks = { colour: () => null, paint: () => {} };
    const faceColour = (id) => (bulk && id ? looks.colour(lookOf(bulk, id)) : null);
    // Paints a body by its faces' own materials, as the drawn ones are.
    faceColour.paint = (body, appearance, materials) => looks.paint(Object.assign(body, {
        appearance: appearance || null, faceAppearances: Array.from(body.faceStarts, (_, k) => (materials?.[k] && lookOf(bulk, materials[k])) || null),
    }));
    const design = components && bulk ? readComponents(bulk) : null;
    await told(0.5);
    const features = bulk ? readTimeline(bulk, [...design?.components.values() ?? []].slice(1).map((component) => component.section)) : [];
    await told(0.6);
    const shown = features.filter((feature) => !feature.copied);
    const timeline = (bulk && inOrder(bulk, shown)) || shown;
    await told(0.7);
    if (bulk) attachParameters(bulk, timeline, readParameters(bulk));
    await told(0.75);
    // What each step puts in, by the occurrences it makes, for its name.
    if (design && timeline.some((step) => step.makes && !step.name)) {
        const occurrences = readOccurrences(bulk, design.components, design.rootComponent);
        const view = new DataView(bulk.buffer, bulk.byteOffset, bulk.byteLength);
        for (const step of timeline) {
            if (step.name) continue;
            // One that adds a copy says which occurrence it is.
            for (let k = 20; step.record !== null && k < 800 && !step.occurrence; k++) {
                const at = step.record + k;
                if (at + 9 > bulk.length || bulk[at - 1] !== 1 || view.getUint32(at + 4, true)) continue;
                if (occurrences.has(view.getUint32(at, true))) step.occurrence = view.getUint32(at, true);
            }
            const puts = step.occurrence ? [occurrences.get(step.occurrence)] : [...occurrences].filter(([id]) => id > step.makes[0] && id <= step.makes[1]).map(([, occurrence]) => occurrence);
            step.puts = [...new Set(puts.map(({ component }) => design.components.get(component)))];
            // A component's own id comes just before the step that makes it, too.
            if (!puts.length) step.puts = [...design.components.values()].filter(({ id }) => id > step.makes[0] && id <= step.makes[1]);
            if (!step.puts.length && step.inside) Object.assign(step, step.inside, { makes: step.makes, parameters: step.parameters });
        }
    }
    if (components && design && components.some((c) => c.instance !== null && c.instance !== design.root)) {
        // Each component names its own bodies; copies of one share them.
        components = nameComponents(components, design);
        const found = readBodies(bulk, components.flatMap((component) => component.component?.bodies || []));
        // Newer files don't say whose each body is, so there all are looked
        // through, and which are hidden isn't known until their exact shapes
        // are read.
        const everyBody = readBodyRecords(bulk);
        for (const component of components) {
            const ids = component.component?.bodies;
            component.hidden = ids ? nameBodies([component], bodyRecords(bulk, ids, found), component.matrix) : [];
            if (!ids) nameBodies([component], everyBody, component.matrix, 0.1);
        }
        nameComponentSketches(components, features);
        // Newer files don't list whose each sketch is either, which matters
        // little where one component has them all.
        const sketched = components.filter((component) => component.sketches.length);
        if (sketched.length === 1 && !sketched[0].component?.sketches) nameSketches(sketched, shown);
        // Each component's own history, from the B-rep file its record names.
        const histories = components.map((component) => (component.component?.brep ? entryEnding(entries, component.component.brep) : null));
        if (histories.some(Boolean)) {
            componentHistories = once((crew) => Promise.all(components.map((component, k) => (histories[k]
                ? readHistoryOf(crew, histories[k], component, { records: everyBody, own: false, bare: sculpted && isBare(bulk, classes, component.component.section) }, component.matrix, faceColour).catch((error) => { if (error.stopped) throw error; return null; }) : null))), histories);
            // A hidden body is known by its record's area and centre, which an
            // imported assembly's records can all be without.
            componentHistories.noneHidden = !everyBody.some((record) => record.area > 0 && record.centre);
            componentSections = components.map((component) => component.component?.section ?? -1);
        }
    } else if (!components && bulk) {
        const guids = (await readReferences(entries)).map(({ guid }) => guid);
        const appearanceOf = Object.assign((id) => (id ? lookOf(bulk, id) : null), { find: (ids) => findLooks(bulk, ids) });
        components = await drawExact(bulk, entries, appearanceOf, guids, (part) => at(0.15 + 0.75 * part), mesher).catch((error) => { if (error.name === 'AbortError') throw error; return null; });
        linkPlaces = components?.links || [];
        const histories = (components || []).map((component) => component.entry || null);
        if (histories.some(Boolean)) {
            const reads = components.map((component, k) => (crew) => (histories[k]
                ? readHistoryOf(crew, histories[k], component, { records: [], own: false }, component.matrix, faceColour).catch((error) => { if (error.stopped) throw error; return null; }) : null));
            componentHistories = once((crew) => Promise.all(reads.map((read) => read(crew))), histories);
            // Hidden bodies are drawn with the rest here.
            componentHistories.noneHidden = true;
            componentSections = components.map((component) => component.component?.section ?? -1);
        }
    } else if (components && bulk) {
        // Everything is the root component's here; a construction plane
        // drawn in a node of its own joins the rest.
        const planesOnly = components.filter((c) => !c.bodies.length && !c.sketches.length);
        const kept = components.filter((c) => c.bodies.length || c.sketches.length);
        if (kept.length && planesOnly.length) {
            kept[0].planes.push(...planesOnly.flatMap((c) => c.planes));
            components = kept;
        }
        // A design whose scene draws nothing of its own (an assembly of
        // designs it references) still has its root component.
        if (!components.length) components.push({ bodies: [], sketches: [], planes: [], instance: null });
        components.forEach((component) => { component.hidden = []; });
        const records = readBodyRecords(bulk);
        if (components.length) components[0].hidden = nameBodies(components, records);
        // The exact geometry draws hidden bodies, so it is read first when
        // there are any. Otherwise it only tells measuring what each face
        // is (a cylinder of this radius, ...), and the viewer asks for it
        // once the design is on screen.
        const root = components[0];
        if (root.hidden.length) {
            const breps = await readBreps(entries);
            if (breps) {
                drawHiddenBodies(root, records, breps);
                describeFaces(root, records, breps);
            }
        } else {
            exactFaces = async () => {
                const breps = await readBreps(entries);
                if (breps) describeFaces(root, records, breps);
                return Boolean(breps);
            };
        }
        nameSketches(components, shown);
        const entry = exactEntry(entries);
        // A linked design's root sits where the design that links it puts it.
        if (entry) brepHistory = once((crew) => readHistoryOf(crew, entry, root, { records, own: true }, root.reference ? root.matrix : null, faceColour), [entry]);
    }
    await at(0.9);
    let moving = null;
    try {
        const directory = bulk && components?.length > 1 && directoryIn(entries);
        if (directory) moving = readJoints(bulk, readDirectory(await unzipEntry(directory), bulk));
    } catch { /* it is drawn all the same */ }
    const hiddenBodies = components ? components.flatMap((component) => component.hidden || []) : [];
    // The density of the design's physical material, in g/cm\u00b3.
    let material = null;
    if (components) {
        const appearances = {
            colours: new Map(), material: null, looks: new Map(), lookNames: new Map(), materialLook: null,
            physical: new Set(), densities: new Set(), classes: new Set(),
        };
        for (const [name, entry] of entries) {
            if (!name.endsWith('.protein')) continue;
            try {
                const asset = listZip(await unzipEntry(entry));
                const properties = entryEnding(asset, 'AssetData/InstanceProperties.bin');
                if (properties) readAppearances(await unzipEntry(properties), appearances);
                const definitions = entryEnding(asset, 'AssetData/DefinitionIteratorProperties.bin');
                if (definitions) readAssetNames(await unzipEntry(definitions), appearances);
            } catch { /* colours are a nicety */ }
        }
        paintBodies(components, appearances);
        // A linked design put in with an appearance has it from this one.
        for (const place of linkPlaces) {
            const colour = place.look && appearances.colours.get(place.look);
            if (colour?.rgb) place.paint = { rgb: colour.rgb, name: appearances.lookNames.get(appearances.looks.get(place.look)) || null };
        }
        if (bulk) says.set(components, { inside: new Map(readInside(bulk).map(({ own, inner, matrix }) => [`${own} in ${inner}`, matrix])), off: readOff(bulk) });
        looks.colour = (id) => (id && appearances.colours.get(id)?.rgb) || null;
        looks.paint = (body) => paintBodies([{ bodies: [body] }], appearances);
        // Only a design with one physical material says which density every
        // body has; a body's own material isn't read.
        if (appearances.physical.size === 1 && appearances.densities.size === 1) {
            material = { density: [...appearances.densities][0] / 1000 };
            if (appearances.classes.size === 1) material.kind = [...appearances.classes][0].split('.').join(' \u203a ');
        }
    }
    // The picture Fusion saved of the design (its own render, as the Data
    // Panel shows it).
    const picture = entryEnding(entries, 'Previews/big.png') || entryEnding(entries, 'Previews/small.png');
    let pictureBytes = null;
    try { pictureBytes = picture ? await unzipEntry(picture) : null; } catch { /* a nicety too */ }
    return {
        components, linkPlaces, timeline, hiddenBodies, material, picture: pictureBytes, exactFaces, brepHistory, componentHistories, componentSections,
        ...(undrawn ? { undrawn } : {}),
        // Its joints, by the occurrences that lead to it: none but in a design
        // that links it.
        jointSets: moving ? [{ chain: [], read: moving }] : [],
        rootName: bulk ? readRootName(bulk) : null,
        upAxis: bulk ? readUpAxis(bulk) : null,
    };
}

// What a design says of what is inside the ones it links to, by its components.
const says = new WeakMap();
// Where each component is in its own file: its id there, and the occurrences it
// is in, the outermost first.
const ways = new WeakMap();
function findWays(components) {
    components.forEach((component, k) => {
        const outer = component.parent === null || component.parent === undefined || component.parent === k ? [] : ways.get(components[component.parent])?.chain || [];
        const own = component.occurrence ?? Number(String(component.instance ?? '').split('/').pop());
        ways.set(component, { id: component.component?.id ?? component.componentId ?? null, chain: k && own ? [...outer, own] : outer });
    });
}

function copyComponent(component) {
    const copy = { ...copyGroup({ ...component, bodies: [] }), bodies: component.bodies.map((body) => copyBody(body)) };
    ways.set(copy, ways.get(component));
    return copy;
}

// Puts what is inside a design just linked, from `first` on, where the design
// that links it has it, and what is in that with it. It can have moved a part
// of the other by itself, or hidden it.
function settleInside(design, first) {
    const { inside, off } = says.get(design.components) || {};
    if (!inside) return;
    const { components } = design;
    const link = ways.get(components[first]).chain;
    const own = sorted(link);
    const moves = new Map();
    for (let k = first; k < components.length; k++) {
        const component = components[k];
        const { id, chain } = ways.get(component);
        const hidden = off(chain, id);
        if (hidden !== undefined && (hidden || component.off)) component.off = hidden;
        const to = k > first && inside.get(`${own} in ${sorted([id, ...chain.slice(link.length)])}`);
        let move = moves.get(component.parent) || null;
        if (to) {
            move = multiply(to, undo(component.matrix || STILL));
            if (move.every((v, j) => Math.abs(v - STILL[j]) < 1e-6)) move = null;
        }
        if (!move) continue;
        moves.set(k, move);
        placeComponent(component, move);
        component.matrix = multiply(move, component.matrix || STILL);
    }
}
const STILL = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// How many times a linked design with a history can be placed and still be read
// again for each.
const READ_AGAIN = 4;
// How deep designs that link designs are followed, and how many are read in
// all: a file could say that its designs each link all the others.
const DEEPEST = 8;
const MOST_READ = 2000;

// The files a design places in itself (its external references, "XREF"), from
// its RedirectionsStream: { file, guid, version } each. One with nothing
// linked can have an empty object where the list goes.
async function readReferences(entries) {
    const redirections = entryEnding(entries, 'RedirectionsStream.dat');
    if (!redirections) return [];
    let stream;
    try { stream = JSON.parse(utf8.decode(await unzipEntry(redirections))); } catch { return []; }
    const listOf = (value) => (Array.isArray(value) ? value : []);
    const versions = new Map(listOf(stream?.designs).map((d) => [d.targetFileName, d['file-version']]));
    return listOf(stream?.references).flatMap((reference) => {
        const guid = reference?.type === 'XREF' && listOf(reference.properties).map((p) => p.neutronRole?.value).find((value) => typeof value === 'string' && value);
        return guid ? [{ file: reference.relativePath, guid, version: versions.get(reference.relativePath) }] : [];
    });
}

// An .f3z's root design can be an assembly of the other designs in it, and
// those of others still. Each has a GUID that the design segment of the one it
// is in writes once for each time it is placed, in the record of the
// occurrence. The scene has where that is, or where there is no scene,
// drawExact does. Where neither knows the occurrence, the GUID is just after
// (or, for some, just before) the reference's placement, a row-major 4×4 of
// doubles. Each referenced design's components join the ones of the design it
// is in, moved there, the referenced design's own root named as Fusion names
// it, with its version. Returns the names of the designs placed.
export async function placeReferences(design, bytes, entries, names, { placed = new Set(), inside = [], left = { reads: MOST_READ }, at: told = () => undefined, mesher } = {}) {
    if (!design.components) return placed;
    findWays(design.components);
    const own = designEntries(listZip(bytes));
    const segment = segmentIn(own);
    const references = (await readReferences(own)).filter(({ file }) => entries.has(file) && !inside.includes(file));
    if (!references.length || !segment) return placed;
    const bulk = await unzipEntry(segment);
    const view = new DataView(bulk.buffer, bulk.byteOffset, bulk.byteLength);
    const matrixAt = (k) => {
        if (k < 0 || k + 128 > bulk.length) return null;
        const m = Array.from({ length: 16 }, (_, j) => view.getFloat64(k + j * 8, true));
        if (m[12] || m[13] || m[14] || m[15] !== 1 || !m.every(Number.isFinite)) return null;
        if ([0, 4, 8].some((r) => Math.abs(Math.hypot(m[r], m[r + 1], m[r + 2]) - 1) > 1e-6)) return null;
        // As the scene's are: column by column.
        return [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, m[3], m[7], m[11], 1];
    };
    const links = readLinks(bulk, references.map(({ guid }) => guid));
    const read = async (file, itsBytes) => {
        if (left.reads-- <= 0) throw new Error('too many linked designs');
        const linked = await readDesign(itsBytes, told(file), mesher);
        if (inside.length < DEEPEST) await placeReferences(linked, itsBytes, entries, names, { placed, inside: [...inside, file], left, at: told, mesher });
        return linked;
    };
    // Read a few at once, and put in in order.
    const reading = fewAtOnce(references.map(({ file, guid }) => async () => {
        const places = [...links].filter(([, link]) => link.guid === guid)
            .flatMap(([id, { at }]) => design.linkPlaces.filter((place) => place.id === id).map((place) => ({ ...place, at })));
        if (!places.length) {
            const at = findUtf16(bulk, guid, 0, bulk.length);
            // One the design no longer places has records left of it.
            if (at < 0 || design.undrawn) return null;
            // Where its record puts it, or without one, the nearest placement.
            const link = [...links.values()].find((one) => one.guid === guid);
            let matrix = link ? rigidAt(view, link.record + PLACE) || link.matrix : null;
            for (let d = 0; d < 800 && !matrix && !link; d++) matrix = matrixAt(at - 4 - 128 - d) || matrixAt(at + guid.length * 2 + d);
            places.push({ at, matrix, parentInstance: null });
        }
        try {
            const bytesOf = await unzipEntry(entries.get(file));
            const first = await read(file, bytesOf);
            if (!first.components?.length) return null;
            // Placed again, one with a history of its own is read again, to roll
            // back by itself. The rest are copied, and so is one placed many
            // times (a screw, say), which has little to roll back, or one that
            // would be worked out from its exact shapes all over again.
            const few = places.length <= READ_AGAIN;
            const again = few && !first.undrawn && (first.brepHistory || first.componentHistories);
            const designs = [first];
            for (let k = 1; k < places.length; k++) {
                designs.push(again ? await read(file, bytesOf) : {
                    ...first, copyOf: first,
                    components: first.components.map(copyComponent),
                    timeline: few ? first.timeline : [], exactFaces: null, brepHistory: null, componentHistories: null,
                });
            }
            // One put in with an appearance has it wherever it has none itself.
            const bare = places.some(({ paint }) => paint) && first.components.map((component) => component.bodies.map(isUnpainted));
            for (const [k, { paint }] of places.entries()) {
                if (!paint) continue;
                designs[k].components.forEach((component, c) => component.bodies.forEach((body, b) => {
                    if (bare[c]?.[b]) Object.assign(body, { color: paint.rgb, appearanceName: paint.name });
                }));
            }
            return { places, designs };
        } catch { return null; }
    }), READ_AT_ONCE);
    for (const [k, { file, version }] of references.entries()) {
        const linked = await reading[k];
        if (!linked) continue;
        const name = names.get(file) || 'Design';
        linked.places.forEach(({ at, id: occurrence, matrix, parent, parentInstance, off }, j) => placeLink(design, linked.designs[j], {
            at, occurrence, matrix, off, name: version ? `${name} v${version}` : name,
            parent: parent ?? design.components.findIndex((component) => component.instance !== undefined && component.instance === parentInstance),
        }));
        placed.add(file);
    }
    return placed;
}

// Adds a linked design's components to the design's, moved to where it is
// placed, its root inside the component `parent` (by place in the list).
function placeLink(design, referenced, { at, occurrence, matrix, parent, name, off }) {
    const first = design.components.length;
    const link = [...(ways.get(design.components[parent])?.chain || []), occurrence];
    referenced.components.forEach((component, k) => {
        const { id, chain } = ways.get(component);
        ways.set(component, { id, chain: [...link, ...chain] });
        if (matrix) {
            placeComponent(component, matrix);
            component.matrix = component.matrix ? multiply(matrix, component.matrix) : matrix;
        }
        if (!k) {
            component.name = name;
            if (off) component.off = true;
        }
        // Its own components sit under its root.
        component.parent = k ? first + (component.parent ?? 0) : parent > 0 ? parent : null;
        component.reference = true;
        // Its numbers are its own.
        component.instance = undefined;
    });
    design.components.push(...referenced.components);
    for (const { chain, read } of referenced.jointSets) design.jointSets.push({ chain: [...link, ...chain], read });
    delete referenced.jointSets;
    settleInside(design, first);
    design.hiddenBodies.push(...(referenced.hiddenBodies || []));
    // Where the root names it, so its insert step can be found; its
    // components, and its own design for its timeline and history.
    (design.links ||= []).push({ at, occurrence, first, count: referenced.components.length, design: referenced });
}

// A linked design's own timeline follows the step that inserts it, as
// Fusion shows it when the link is opened. The root names each link a little
// before the record of the step that inserts it, so each insert step takes
// the nearest name before it that no other step has taken.
export function linkTimelines(design) {
    const links = design.links || [];
    if (!links.length) return;
    const inserts = design.timeline.filter((step) => /insert/i.test(step.name || '') && Number.isFinite(step.at));
    const pairs = [];
    inserts.forEach((step) => links.forEach((link, k) => { if (link.at < step.at) pairs.push([step.at - link.at, step, k]); }));
    const taken = new Set();
    for (const [, step, k] of pairs.sort((x, y) => x[0] - y[0])) {
        if (step.link !== undefined || taken.has(k)) continue;
        step.link = k;
        taken.add(k);
    }
    const timeline = [];
    for (const step of design.timeline) {
        timeline.push(step);
        if (step.link === undefined) continue;
        for (const own of links[step.link].design.timeline || []) timeline.push({ ...own, link: step.link, linked: true });
    }
    design.timeline = timeline;
}

// Joins the parts as the design's joints say, and those of the designs it
// links, once all are in place.
export function joinParts(design) {
    const { components, jointSets } = design;
    delete design.jointSets;
    if (!components || !jointSets.length) return;
    if (!ways.has(components[0])) findWays(components);
    const joined = joinComponents(components, jointSets, (component) => ways.get(component));
    if (joined.joints.length) Object.assign(design, joined);
}

// Says which step put each component in: `since`, by component, is how many
// steps in it is there (0 for what always is), never before what it sits in.
// The steps with no name of their own are named after what they put in.
export function placeInTimeline(design) {
    const { components, timeline } = design;
    if (!components || !timeline.some((step) => step.makes)) {
        for (const step of timeline) step.name ??= step.command || 'Unnamed step';
        return;
    }
    // (One drawn from its exact shape says which occurrence it is itself.)
    const occurrences = components.map((component) => {
        if (component.reference) return null;
        if (component.instance === null || component.instance === undefined) return component.occurrence ?? null;
        return Number(String(component.instance).split('/').pop());
    });
    for (const { first, occurrence } of design.links || []) occurrences[first] = occurrence ?? null;
    const making = timeline.map((step, k) => ({ step, k })).filter(({ step }) => step.makes && !step.linked).sort((a, b) => a.step.makes[1] - b.step.makes[1]);
    const seen = new Set();
    const made = new Map();
    design.since = components.map(() => 0);
    components.forEach((component, k) => {
        const from = component.parent ?? null;
        const base = from !== null && from < k ? design.since[from] : 0;
        const maker = occurrences[k] === null ? null : making.find(({ step }) => step.occurrence === occurrences[k]) || making.find(({ step }) => occurrences[k] > step.makes[0] && occurrences[k] <= step.makes[1]);
        design.since[k] = Math.max(base, maker ? maker.k + 1 : 0);
        if (maker) made.set(maker.step, [...made.get(maker.step) || [], component]);
    });
    for (const step of timeline) {
        const own = made.get(step) || [];
        // Mirroring components makes a step of each, which the file calls a
        // DerivedInstance: the component it makes says more.
        if (own.length && /^DerivedInstance\d*$/.test(step.name)) step.name = null;
        const removed = /^Remove(Body|Instance)\d*$/.exec(step.name);
        if (removed) step.title = removed[1] === 'Body' ? 'Remove Body' : 'Remove Component';
        if (step.name && !(own.length && /^(screw|nut|bolt|washer)\d*$/i.test(step.name))) continue;
        const all = [...new Set([...own.map((component) => component.component || component), ...step.puts || []])];
        const fresh = !all.length || all.some((component) => !seen.has(component));
        for (const component of all) seen.add(component);
        if (!all.length) {
            // "RemoveBody-Body15" is Remove Body, of Body15.
            const [command, ...rest] = (step.command || '').split('-');
            if (command) step.title = command.replace(/([a-z])([A-Z])/g, '$1 $2');
            step.name = rest.join('-') || step.title || 'Unnamed step';
            step.kind = 'other';
            continue;
        }
        step.kind = 'component';
        step.title = step.name ? 'Insert Fastener' : !fresh ? 'Component Copy' : 'New Component';
        const names = [...new Set((own.length ? own : all).map((component) => component.name).filter(Boolean))];
        step.name ||= names.length > 1 ? `${names[0]} and ${names.length - 1} more` : names[0] || 'Component';
    }
}
