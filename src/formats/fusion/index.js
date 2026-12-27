// Reads a Fusion design (.f3d, or the .f3z archive that wraps one) far enough
// to preview it: the bodies and sketches Fusion last drew, and the timeline.
//
// Nothing here rebuilds geometry. A saved design carries the display meshes
// Fusion itself drew (OGS.BlobFolder: a "world" scene graph and the
// "stream_mesh_000" buffers it points into), so a preview is a matter of
// slicing those buffers. The timeline comes from the design segment, where
// every feature is stored as a record holding its name, its number and the id
// of the feature before it.
//
// The format is undocumented, so every read is defensive: a record that does
// not parse is skipped, and a design with no mesh cache or no timeline says so
// rather than failing. It needs no page, so it can run outside a browser.

import { later } from '../../core/background.js';
import { orWithCadmpeg } from '../../core/instead.js';
import { pace } from '../../core/pace.js';
import { listZip, unzipEntry } from '../../core/zip.js';
import { entryEnding } from './bytes.js';
import { joinParts, linkTimelines, placeInTimeline, placeReferences, readDesign } from './design.js';
import { brepMesher } from './exact.js';
import { getReady, withHistory } from './rollback.js';

const utf8 = new TextDecoder();

// The design in a .f3d or .f3z file. An .f3z holds the design (named by its
// manifest) beside any designs it references, which are listed, not drawn.
export async function readFusionFile(buffer, options = {}) {
    const mesher = brepMesher(options.remember);
    try {
        return await readWith(mesher, buffer, options);
    } finally {
        mesher.stop();
    }
}

async function readWith(mesher, buffer, { progress = () => {}, signal } = {}) {
    const bytes = new Uint8Array(buffer);
    const entries = listZip(bytes);
    // When Fusion wrote the file out (the zip's own times; Fusion keeps no
    // other dates in it).
    const saved = [...entries.values()].map((entry) => entry.saved).filter(Boolean).sort().pop();
    const details = saved ? [['Exported', `${saved} (local time)`]] : [];
    const manifest = entries.get('Manifest.json');
    if (!manifest && !entryEnding(entries, 'Manifest.dat')) throw new Error('not a Fusion design');
    if (!manifest) {
        const design = await readDesign(bytes, pace(new Map([['', bytes.length]]), progress, signal)(''), mesher);
        joinParts(design);
        placeInTimeline(design);
        return { name: null, references: [], details, ...design };
    }

    const root = JSON.parse(utf8.decode(await unzipEntry(manifest))).root;
    const names = new Map();
    const description = entries.get('DesignDescription.json');
    if (description) {
        try {
            const graphs = JSON.parse(utf8.decode(await unzipEntry(description))).designDescription.designGraphs;
            for (const object of graphs.flatMap((graph) => graph.designObjects)) {
                if (object.relativePath) names.set(object.relativePath, object.displayName || object.friendlyName);
            }
        } catch { /* names are a nicety */ }
    }
    const designs = [...entries.keys()].filter((name) => name.endsWith('.f3d'));
    const rootName = entries.has(root) ? root : designs[0];
    if (!rootName) throw new Error('no design in the archive');
    const rootBytes = await unzipEntry(entries.get(rootName));
    const at = pace(new Map(designs.map((name) => [name, entries.get(name).size])), progress, signal);
    const design = await readDesign(rootBytes, at(rootName), mesher);
    // Designs the root references (an assembly built from other designs)
    // are drawn where it places them.
    const placedNames = await placeReferences(design, rootBytes, entries, names, { at, mesher });
    joinParts(design);
    linkTimelines(design);
    placeInTimeline(design);
    return {
        name: names.get(rootName) || null,
        references: designs.filter((name) => name !== rootName && !placedNames.has(name)).map((name) => names.get(name) || name),
        details,
        ...design,
    };
}

export const fusion = {
    id: 'fusion',
    extensions: {
        '.f3d': { label: 'Fusion', tier: 'native' },
        '.f3z': { label: 'Fusion', tier: 'native' },
    },
    async open({ buffer, name }, ctx) {
        const { progress, signal, remember, remembers } = ctx;
        return orWithCadmpeg(async () => {
            const design = withHistory(await readFusionFile(buffer, { progress, signal, remember: remembers ? remember : null }));
            later((left) => getReady(design, left), signal);
            return design;
        }, ctx, { buffer, name, format: 'f3d', label: 'Fusion' });
    },
};
