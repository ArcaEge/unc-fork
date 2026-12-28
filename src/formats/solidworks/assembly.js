// An assembly (.SLDASM).

import { appearances } from './appearances.js';
import { pathOf, readComponents } from './components.js';
import { faceColours, readFaces } from './display.js';
import { readFeatures } from './features.js';
import { partShapes } from './history.js';
import { fileDetails, materialOf, previewBytes } from './info.js';
import { jointsOf, readMates } from './mates.js';
import { unescape } from '../../core/names.js';
import { cross, dot, length } from '../../core/vectors.js';
import { listSections, section, strings } from './sections.js';
import { addSketches, movedSketch } from './sketches.js';
import { countFaces, placedBody, readTessellations } from './tessellations.js';

// A component's place, as components.js gives it, as a 3×4 by rows that also
// takes the metres of its mesh to centimetres.
const placement = (m) => m && [
    m[0] * 100, m[4] * 100, m[8] * 100, m[12] * 100,
    m[1] * 100, m[5] * 100, m[9] * 100, m[13] * 100,
    m[2] * 100, m[6] * 100, m[10] * 100, m[14] * 100,
];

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

    const placed = readComponents(tree);
    const tessellations = new Map((await readTessellations(sections, directoryBytes, status)).reverse().map(({ name, mesh }) => [pathOf(name), mesh]));
    const lists = await section(sections, 'Contents/DisplayLists');
    const labels = lists ? strings(lists).filter((s) => s.text.includes('@')) : [];
    const listMarks = lists ? appearances(lists) : [];
    const labelled = new Map(labels.map(({ at, text }, k) => [pathOf(text), { from: at, to: labels[k + 1]?.at ?? Infinity }]).reverse());
    // The appearances listed for a component.
    const marksOf = (path) => {
        const label = labelled.get(path);
        return label ? listMarks.filter((m) => m.rgb && m.at > label.from && m.at < label.to) : [];
    };
    const keywords = await section(sections, 'swXmlContents/KeyWords');
    const xml = keywords ? new TextDecoder().decode(keywords) : '';
    const name = xml.match(/<Keywords\b[^>]*\bName="([^"]*)"/)?.[1];

    const timeline = readFeatures(xml);
    const components = [{ name: null, bodies: [], sketches: await addSketches(sections, xml, timeline), hidden: [] }];
    // The sketches of each part, which only its own file has. The timeline is
    // the assembly's and finds a sketch by its name, so a part's sketch of the
    // same name as one of those says which part it is in.
    const taken = new Set(timeline.filter((step) => step.sketch).map((step) => step.name));
    // What a part's own file says of it, read once however many there are.
    const known = new Map();
    const readPart = async (file) => {
        const partSections = listSections(new Uint8Array(await part(file)));
        const partLists = await section(partSections, 'Contents/DisplayLists');
        const partWords = await section(partSections, 'swXmlContents/KeyWords');
        const words = partWords ? new TextDecoder().decode(partWords) : '';
        const partFaces = partLists ? readFaces(partLists) : [];
        return {
            material: partWords ? materialOf(words) : null,
            sketches: await addSketches(partSections, words, readFeatures(words)).catch(() => []),
            names: new Set(partLists ? appearances(partLists).map((m) => m.name) : []),
            colours: partLists ? faceColours(partLists, partFaces) : [],
        };
    };
    const partOf = (file) => {
        if (!part || !file) return null;
        if (!known.has(file)) known.set(file, readPart(file).catch(() => null));
        return known.get(file);
    };
    let drawn = 0;
    const exactly = partShapes();
    for (const { name: called, number, path, file, place, hidden, parent, assembly } of placed) {
        const component = { name: called, label: `${called}<${number}>`, bodies: [], sketches: [], hidden: [] };
        if (parent !== null) component.parent = parent + 1;
        components.push(component);
        const mesh = tessellations.get(path);
        // What is in a sub-assembly has meshes, not the sub-assembly.
        if (assembly && !mesh) {
            if (hidden) component.off = true;
            continue;
        }
        const matrix = placement(place);
        if (!mesh || !matrix) {
            component.hidden.push(called);
            continue;
        }
        status({ stage: 'placing', name: called });
        const count = countFaces(mesh);
        if (!count) {
            component.hidden.push(called);
            continue;
        }

        // Colours. The assembly lists the appearances each component is
        // shown with, one set on the component in the assembly first. Where
        // the part's own file is here, its faces' appearances are used,
        // unless the assembly sets one the part doesn't have, which then
        // covers the whole component. Without the part, the first is used.
        // One with another's mesh is listed with none, and looks like that one.
        let marks = marksOf(path);
        if (!marks.length) marks = marksOf(pathOf(mesh.owner));
        let colours = null;
        const given = await partOf(file);
        if (given) {
            component.sketches = given.sketches.map((sketch) => ({
                ...movedSketch(sketch, matrix),
                name: taken.has(sketch.name) ? `${sketch.name} (${component.label})` : sketch.name,
            }));
            const added = marks.find((m) => !given.names.has(m.name));
            if (added) colours = new Array(count).fill(added.rgb);
            else if (given.colours.length === count) colours = given.colours;
        }
        if (!colours) colours = new Array(count).fill(marks[0] ? marks[0].rgb : null);
        // (One that is mirrored or scaled keeps its mesh.)
        const turn = matrix.map((v, k) => (k % 4 === 3 ? v : v / 100));
        const rigid = isTurn(turn) ? turn : null;
        const body = placedBody(mesh, matrix, rigid, colours);
        body.name = called;
        if (given?.material) body.material = given.material;
        if (hidden) body.hidden = true;
        if (given && rigid) exactly(body, file, async () => listSections(new Uint8Array(await part(file))), rigid);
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
            placed.forEach(({ path }, k) => index.set(path, k + 1));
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
    // What is in a sub-assembly moves with it: its own mates aren't listed.
    const carried = placed.flatMap(({ parent }, k) => (parent === null ? [] : [[k + 1, parent + 1]]));
    const { unit, details } = await fileDetails(sections);
    return {
        joints,
        grounded,
        ...(joints.length && carried.length ? { carried } : {}),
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
