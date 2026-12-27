// An assembly (.SLDASM).

import { bodyFrom } from '../../kernels/shared.js';
import { appearances } from './appearances.js';
import { faceColours, meshOf, paint, readFaces } from './display.js';
import { readFeatures } from './features.js';
import { partShapes } from './history.js';
import { fileDetails, materialOf, previewBytes } from './info.js';
import { jointsOf, readMates } from './mates.js';
import { unescape } from '../../core/names.js';
import { cross, dot, length } from '../../core/vectors.js';
import { attributes, find, listSections, section, strings } from './sections.js';
import { addSketches, movedSketch } from './sketches.js';

// A component's place as SolidWorks writes it: a 4×4 matrix by rows, its
// rotation in the first three rows and its offset in the last, in metres.
// As a 3×4 (column vectors, centimetres).
function placement(text) {
    const m = (text || '').trim().split(/\s+/).map(Number);
    if (m.length !== 16 || m.some((v) => !Number.isFinite(v))) return null;
    return [
        m[0] * 100, m[4] * 100, m[8] * 100, m[12] * 100,
        m[1] * 100, m[5] * 100, m[9] * 100, m[13] * 100,
        m[2] * 100, m[6] * 100, m[10] * 100, m[14] * 100,
    ];
}

// Whether a 3×4 only turns and moves things.
function isTurn(m) {
    const [x, y, z] = [[m[0], m[4], m[8]], [m[1], m[5], m[9]], [m[2], m[6], m[10]]];
    return [x, y, z].every((v) => Math.abs(length(v) - 1) < 1e-6) && dot(cross(x, y), z) > 0.999999;
}

// `part(fileName)`, where given, returns a part file from beside the
// assembly (as in a zip) or null. A part's own file says which of its
// faces have which appearance; the assembly only names one per component.
export async function readSolidWorksAssembly(buffer, { part = null, status = () => {} } = {}) {
    const sections = listSections(new Uint8Array(buffer));
    status({ stage: 'reading', what: 'assembly' });
    const treeBytes = await section(sections, 'swXmlContents/COMPINSTANCETREE');
    const tree = treeBytes ? new TextDecoder().decode(treeBytes) : '';
    const directoryBytes = await section(sections, 'FaceTessellations/Directory');
    if (!tree || !directoryBytes) throw new Error('its parts have no display data. Saving it again in SolidWorks adds it');

    // Which part file each component is, by the model it refers to.
    const files = new Map([...tree.matchAll(/<swFile\b([^>]*)>/g)].map(([, text]) => attributes(text)).map((a) => [a.id, a.swPath || '']));
    const models = new Map([...tree.matchAll(/<swModel\b([^>]*)>/g)].map(([, text]) => attributes(text)).map((a) => [a.id, files.get(a.swFileRef) || '']));
    const references = [...tree.matchAll(/<swReference\b([^>]*)>/g)].map(([, text]) => attributes(text));

    // Where each component's faces are: its name, then an id, then the
    // section that holds them; its faces start at that id in the section.
    const places = [];
    const list = strings(directoryBytes);
    list.forEach(({ at, text }, k) => {
        if (!/^\d{3}-\d{3}-\d{3}$/.test(text)) return;
        const owner = list.slice(0, k).reverse().find((s) => s.text.includes('@'));
        if (owner && at >= 8) places.push({ name: owner.text, chunk: text, id: directoryBytes.subarray(at - 8, at) });
    });
    const chunks = new Map();
    for (const name of new Set(places.map((p) => p.chunk))) {
        status({ stage: 'unpacking', what: 'parts' });
        chunks.set(name, await section(sections, `FaceTessellations/${name}`));
    }
    for (const placeOf of places) {
        const chunk = chunks.get(placeOf.chunk);
        placeOf.start = chunk ? find(chunk, placeOf.id) : -1;
    }

    const lists = await section(sections, 'Contents/DisplayLists');
    const labels = lists ? strings(lists).filter((s) => s.text.includes('@')) : [];
    const listMarks = lists ? appearances(lists) : [];
    const keywords = await section(sections, 'swXmlContents/KeyWords');
    const xml = keywords ? new TextDecoder().decode(keywords) : '';
    const name = xml.match(/<Keywords\b[^>]*\bName="([^"]*)"/)?.[1];

    const timeline = readFeatures(xml);
    const components = [{ name: null, bodies: [], sketches: await addSketches(sections, xml, timeline), hidden: [] }];
    // The sketches of each part, which only its own file has. The timeline is
    // the assembly's and finds a sketch by its name, so a part's sketch of the
    // same name as one of those says which part it is in.
    const taken = new Set(timeline.filter((step) => step.sketch).map((step) => step.name));
    const sketched = new Map();
    const sketchesOf = (file, partSections, words) => {
        if (!sketched.has(file)) sketched.set(file, addSketches(partSections, words, readFeatures(words)));
        return sketched.get(file);
    };
    let drawn = 0;
    const exactly = partShapes();
    for (const reference of references) {
        if (reference.swSuppressed === 'YES') continue;
        const key = `${reference.swName}-${reference.swReferenceNumber}@`;
        const component = { name: reference.swName, label: `${reference.swName}<${reference.swReferenceNumber}>`, bodies: [], sketches: [], hidden: [] };
        components.push(component);
        const placeOf = places.find((p) => p.name.startsWith(key));
        const chunk = placeOf && chunks.get(placeOf.chunk);
        const matrix = placement(reference.swTransform);
        if (!placeOf || !chunk || placeOf.start < 0 || !matrix) {
            component.hidden.push(reference.swName);
            continue;
        }
        status({ stage: 'placing', name: reference.swName });
        const ends = places.filter((p) => p.chunk === placeOf.chunk && p.start > placeOf.start).map((p) => p.start);
        const faces = readFaces(chunk.subarray(placeOf.start, ends.length ? Math.min(...ends) : chunk.length));
        if (!faces.length) {
            component.hidden.push(reference.swName);
            continue;
        }

        // Colours. The assembly lists the appearances each component is
        // shown with, one set on the component in the assembly first. Where
        // the part's own file is here, its faces' appearances are used,
        // unless the assembly sets one the part doesn't have, which then
        // covers the whole component. Without the part, the first is used.
        const label = labels.find((s) => s.text.startsWith(key));
        const after = label ? labels.find((s) => s.at > label.at) : null;
        const marks = label ? listMarks.filter((m) => m.rgb && m.at > label.at && (!after || m.at < after.at)) : [];
        let colours = null;
        let material = null;
        const file = (models.get(reference.swModelRef) || '').split(/[\\/]/).pop();
        const partBuffer = part && file ? await part(file).catch(() => null) : null;
        if (partBuffer) {
            try {
                const partSections = listSections(new Uint8Array(partBuffer));
                const partLists = await section(partSections, 'Contents/DisplayLists');
                const partWords = await section(partSections, 'swXmlContents/KeyWords');
                const words = partWords ? new TextDecoder().decode(partWords) : '';
                material = partWords ? materialOf(words) : null;
                component.sketches = (await sketchesOf(file, partSections, words)).map((sketch) => ({
                    ...movedSketch(sketch, matrix),
                    name: taken.has(sketch.name) ? `${sketch.name} (${component.label})` : sketch.name,
                }));
                const partFaces = partLists ? readFaces(partLists) : [];
                const own = new Set(partLists ? appearances(partLists).map((m) => m.name) : []);
                const added = marks.find((m) => !own.has(m.name));
                if (added) colours = faces.map(() => added.rgb);
                else if (partFaces.length === faces.length) colours = faceColours(partLists, partFaces);
            } catch {
                colours = null;
            }
        }
        if (!colours) colours = faces.map(() => (marks[0] ? marks[0].rgb : null));
        const mesh = meshOf(faces, colours);
        const body = paint(bodyFrom([mesh], matrix), mesh.colours);
        body.name = reference.swName;
        if (material) body.material = material;
        if (reference.swHidden === 'YES') body.hidden = true;
        // (One that is mirrored or scaled keeps its mesh.)
        const rigid = matrix.map((v, k) => (k % 4 === 3 ? v : v / 100));
        if (partBuffer && isTurn(rigid)) exactly(body, file, async () => listSections(new Uint8Array(await part(file))), rigid);
        component.bodies.push(body);
        drawn++;
    }
    if (!drawn) throw new Error("none of its parts' display data could be read");

    // Mates, as joints between the components they join.
    let joints = [];
    try {
        const matesBytes = await section(sections, 'Contents/Config-0-MatesList');
        if (matesBytes) {
            const index = new Map();
            references.filter((r) => r.swSuppressed !== 'YES').forEach((r, k) => index.set(`${r.swName}-${r.swReferenceNumber}`, k + 1));
            joints = jointsOf(readMates(matesBytes))
                .map((joint) => ({ ...joint, a: index.get(joint.a) ?? null, b: index.get(joint.b) ?? null }))
                .filter((joint) => joint.a !== null && joint.b !== null);
        }
    } catch {
        joints = [];
    }
    // Which part is fixed in place isn't read from the file; SolidWorks
    // fixes the first part put in an assembly unless told otherwise, so
    // that one holds still and the rest move about it.
    const grounded = joints.length && components.length > 1 ? [1] : [];
    const { unit, details } = await fileDetails(sections);
    return {
        joints,
        grounded,
        name: name ? unescape(name) : null,
        rootName: null,
        references: [],
        unit,
        details,
        components,
        timeline,
        hiddenBodies: [],
        // Z up, like parts.
        upAxis: 'z',
        // The picture SolidWorks saves with the file.
        picture: await previewBytes(sections),
    };
}
