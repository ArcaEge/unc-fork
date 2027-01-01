// unc: reads CAD files and hands back what is in them, ready to draw.
//
//     const unc = createUnc();
//     const design = await unc.open('/files/bracket.f3d', { onProgress });
//
// docs/using-unc.md says what a design holds, docs/plugins.md how to add a
// kind of file.

import { collection } from './core/collection.js';
import { quiet } from './core/background.js';
import { download, readLocal, sizeOf } from './core/download.js';
import { readable } from './core/errors.js';
import { finish } from './core/finish.js';
import { extensionOf, fileNameOf } from './core/names.js';
import { savedModels } from './core/saved.js';
import { threedxml } from './formats/3dxml/index.js';
import { cadmpeg } from './formats/cadmpeg/index.js';
import { dwg } from './formats/dwg/index.js';
import { dxf } from './formats/dxf/index.js';
import { freecad } from './formats/freecad/index.js';
import { fusion } from './formats/fusion/index.js';
import { gcode } from './formats/gcode/index.js';
import { gltf } from './formats/gltf/index.js';
import { jt } from './formats/jt/index.js';
import { obj } from './formats/obj/index.js';
import { parasolid } from './formats/parasolid/index.js';
import { ply } from './formats/ply/index.js';
import { solidworks } from './formats/solidworks/index.js';
import { step } from './formats/step/index.js';
import { stl } from './formats/stl/index.js';
import { threemf } from './formats/3mf/index.js';
import { zip } from './formats/zip/index.js';
import { ready } from './kernels/module.js';
import { occtMesher } from './occt/mesher.js';

export * as measure from './measure/index.js';
export { rounded } from './core/rounded.js';
export { newestOnly } from './core/worker-client.js';
export { ready };

// Every kind of file unc reads by itself. Each is a plugin like any other.
export const formats = [fusion, freecad, solidworks, step, parasolid, cadmpeg, threedxml, jt, stl, threemf, obj, ply, gltf, dwg, dxf, gcode, zip];

const OCCT = 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/';

// `plugins` adds kinds of file, or replaces unc's own (the last to name an
// extension reads it). `occtBase` is the folder occt-import-js is served
// from, for FreeCAD, STEP, IGES and BREP files; `mesher` replaces it with
// another way to mesh those. `remember` keeps what was slow to mesh on the
// device's disk for the next time: true, or { limit }, in bytes.
export function createUnc({ plugins = [], occtBase = OCCT, mesher = () => occtMesher(occtBase), remember = false } = {}) {
    const saved = remember && savedModels(remember === true ? {} : remember);
    const byId = new Map();
    const byExtension = new Map();
    for (const format of [...formats, ...plugins]) {
        byId.set(format.id, format);
        for (const [extension, about] of Object.entries(format.extensions || {})) byExtension.set(extension, { ...about, id: format.id, extension });
    }
    // What reads a file of this name: { id, extension, label, tier }, or null.
    const formatOf = (name) => byExtension.get(extensionOf(name)) || null;

    // What a format is given to work with, besides the file.
    function context({ onProgress = () => {}, onBodies = null, signal, sibling = null }) {
        return {
            progress: onProgress,
            // Takes some bodies before the design is ready, or null.
            bodies: onBodies,
            signal,
            // Another file beside this one, by name: a buffer, or null.
            sibling: sibling || (async () => null),
            // Reads a file inside this one with another format, by its id.
            read: (id, source) => byId.get(id).open({ extension: Object.keys(byId.get(id).extensions || {})[0], ...source }, context({ signal, sibling })),
            // What `make` gives for these bytes (meshes, as a mesher gives
            // them), from an earlier time if that was kept.
            remember: (bytes, what, make) => (saved ? saved(bytes, `${what} ${occtBase}`, make) : make()),
            // Whether `remember` keeps anything, for a format that does
            // extra work only to share what it would keep.
            remembers: Boolean(saved),
            // Starts OpenCascade: { mesh(bytes, kind), stop() }. It stops by
            // itself when the opening is called off.
            mesher() {
                const worker = mesher();
                signal?.addEventListener('abort', () => worker.stop(), { once: true });
                return worker;
            },
        };
    }

    async function loadFrom(source, { onProgress = () => {}, signal }) {
        if (typeof source === 'function') return source(onProgress);
        if (typeof source === 'string' || source instanceof URL) {
            const address = String(source);
            return /^file:/i.test(address) ? readLocal(address) : download(address, onProgress, { signal });
        }
        if (source instanceof ArrayBuffer) return source;
        if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer, source.byteOffset, source.byteLength).slice().buffer;
        if (typeof source?.arrayBuffer === 'function') return source.arrayBuffer();
        throw new TypeError('unc.open takes an address, a File or Blob, a buffer or a { kind } a plugin reads');
    }

    // Opens a file: an address, a File or Blob, a buffer, or { kind: 'plugin id', ... }
    // for a plugin that reads something other than files.
    //
    // Options: onProgress(event), onBodies(bodies, { upAxis }) (given some of the
    // bodies of a big STEP file as they get ready, or a big CATIA part's own rough
    // mesh of itself), signal (an AbortSignal), name (the file's
    // name, where the source doesn't give it), format (a format's id, where
    // the name doesn't say) and sibling(name) (gives the bytes of a file
    // beside this one, or null).
    async function open(source, options = {}) {
        const { signal } = options;
        quiet();
        const ctx = context(options);
        const settle = (answer) => {
            signal?.throwIfAborted();
            if (answer?.kind === 'collection') return collection(answer, { formatOf, open });
            return answer?.kind === 'picture' ? answer : finish(answer);
        };
        const guarded = async (work) => {
            try {
                return await work();
            } catch (error) {
                throw signal?.aborted ? error : readable(error);
            }
        };
        if (source?.kind && byId.has(source.kind)) {
            await ready();
            return guarded(async () => settle(await byId.get(source.kind).open({ source }, ctx)));
        }
        const address = typeof source === 'string' || source instanceof URL ? fileNameOf(source) : '';
        const name = options.name ?? (source?.name || address);
        const found = formatOf(name);
        const format = byId.get(options.format ?? found?.id);
        if (!format) throw new Error("it isn't a kind of file this preview can read");
        const about = found?.id === format.id ? found : { extension: Object.keys(format.extensions || {})[0], ...Object.values(format.extensions || {})[0] };
        const [buffer] = await Promise.all([loadFrom(source, options), ready()]);
        signal?.throwIfAborted();
        const file = { buffer, name, extension: about.extension };
        ctx.progress({ stage: 'reading' });
        // A collection or a saved picture has its own words for what's wrong.
        if (about.tier === 'collection' || about.tier === 'picture') return settle(await format.open(file, ctx));
        if (buffer.byteLength === 0) throw new Error('the file is empty');
        return guarded(async () => settle(await format.open(file, ctx)));
    }

    return { open, formatOf, sizeOf, ready };
}
