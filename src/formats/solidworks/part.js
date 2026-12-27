// A part (.SLDPRT).

import { bodyFrom } from '../../kernels/shared.js';
import { readSolidWorksAssembly } from './assembly.js';
import { TO_CM, faceColours, meshOf, paint, readFaces } from './display.js';
import { readFeatures } from './features.js';
import { partHistory } from './history.js';
import { fileDetails, materialOf, previewBytes } from './info.js';
import { unescape } from '../../core/names.js';
import { listSections, section } from './sections.js';
import { addSketches } from './sketches.js';

export async function readSolidWorksFile(buffer, options = {}) {
    const sections = listSections(new Uint8Array(buffer));
    if (sections.has('swXmlContents/COMPINSTANCETREE')) return readSolidWorksAssembly(buffer, options);
    const lists = await section(sections, 'Contents/DisplayLists');
    const faces = lists ? readFaces(lists) : [];
    if (!faces.length) throw new Error('it has no display data. Saving it again in SolidWorks adds it');
    const mesh = meshOf(faces, faceColours(lists, faces));
    const body = paint(bodyFrom([mesh], TO_CM), mesh.colours);
    body.name = 'Body1';
    const keywords = await section(sections, 'swXmlContents/KeyWords');
    const xml = keywords ? new TextDecoder().decode(keywords) : '';
    const name = xml.match(/<Keywords\b[^>]*\bName="([^"]*)"/)?.[1];
    const material = materialOf(xml);
    if (material) body.material = material;
    const timeline = readFeatures(xml);
    const sketches = await addSketches(sections, xml, timeline);
    const { unit, details } = await fileDetails(sections);
    return {
        name: name ? unescape(name) : null,
        rootName: null,
        references: [],
        unit,
        details,
        components: [{ name: null, bodies: [body], sketches, hidden: [] }],
        timeline,
        hiddenBodies: [],
        // Parts and assemblies start Z up. The up button switches to Y up,
        // which is how SolidWorks itself shows them.
        upAxis: 'z',
        // The picture SolidWorks saves with the file.
        picture: await previewBytes(sections),
        ...(await partHistory(sections, timeline, body)),
    };
}
