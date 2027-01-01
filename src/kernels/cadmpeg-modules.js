// The modules that cadmpeg is built as (scripts/build-cadmpeg.mjs), each with
// only some of its formats, by its names for them: all at once would be far too
// much for a page to fetch. They are kept gzipped, a fifth of their size. Each
// address is written out, so that whatever bundles unc finds the file.

export const MODULES = {
    'write-step': { formats: ['step'], url: () => new URL('./cadmpeg/write-step.wasm.gz', import.meta.url) },
    'write-iges': { formats: ['iges'], url: () => new URL('./cadmpeg/write-iges.wasm.gz', import.meta.url) },
    'write-parasolid': { formats: ['xt'], url: () => new URL('./cadmpeg/write-parasolid.wasm.gz', import.meta.url) },
    'write-solidworks': { formats: ['sldprt'], url: () => new URL('./cadmpeg/write-solidworks.wasm.gz', import.meta.url) },
    'write-fusion': { formats: ['f3d'], url: () => new URL('./cadmpeg/write-fusion.wasm.gz', import.meta.url) },
    'write-freecad': { formats: ['fcstd'], url: () => new URL('./cadmpeg/write-freecad.wasm.gz', import.meta.url) },
    'write-rhino': { formats: ['rhino'], url: () => new URL('./cadmpeg/write-rhino.wasm.gz', import.meta.url) },
    'write-solidcraft': { formats: ['solidcraft'], url: () => new URL('./cadmpeg/write-solidcraft.wasm.gz', import.meta.url) },
    'write-usd': { formats: ['usd'], url: () => new URL('./cadmpeg/write-usd.wasm.gz', import.meta.url) },
    'read-inventor': { formats: ['inventor'], url: () => new URL('./cadmpeg/read-inventor.wasm.gz', import.meta.url) },
    'read-catia': { formats: ['catia'], url: () => new URL('./cadmpeg/read-catia.wasm.gz', import.meta.url) },
    'read-creo': { formats: ['creo'], url: () => new URL('./cadmpeg/read-creo.wasm.gz', import.meta.url) },
    'read-nx': { formats: ['nx'], url: () => new URL('./cadmpeg/read-nx.wasm.gz', import.meta.url) },
    'read-solidedge': { formats: ['solidedge'], url: () => new URL('./cadmpeg/read-solidedge.wasm.gz', import.meta.url) },
    'read-solidworks': { formats: ['sldprt'], url: () => new URL('./cadmpeg/read-solidworks.wasm.gz', import.meta.url) },
    'read-fusion': { formats: ['f3d'], url: () => new URL('./cadmpeg/read-fusion.wasm.gz', import.meta.url) },
    'read-rhino': { formats: ['rhino'], url: () => new URL('./cadmpeg/read-rhino.wasm.gz', import.meta.url) },
    'read-usd': { formats: ['usd'], url: () => new URL('./cadmpeg/read-usd.wasm.gz', import.meta.url) },
    'read-acis': { formats: ['sat', 'alibre', 'ironcad'], url: () => new URL('./cadmpeg/read-acis.wasm.gz', import.meta.url) },
    'read-shapr3d': { formats: ['shapr3d'], url: () => new URL('./cadmpeg/read-shapr3d.wasm.gz', import.meta.url) },
    'read-solidcraft': { formats: ['solidcraft'], url: () => new URL('./cadmpeg/read-solidcraft.wasm.gz', import.meta.url) },
    'read-exchange': { formats: ['step', 'onshape', 'pvz', 'edrawings'], url: () => new URL('./cadmpeg/read-exchange.wasm.gz', import.meta.url) },
    'read-dwg': { formats: ['dwg'], url: () => new URL('./cadmpeg/read-dwg.wasm.gz', import.meta.url) },
    'read-others': { formats: ['skp', 'prc', 'rvt', 'zw3d', 'vwx'], url: () => new URL('./cadmpeg/read-others.wasm.gz', import.meta.url) },
};

// The module that writes or reads a format (`what` is either word), of which the
// target can say more after a colon.
export function moduleFor(what, format) {
    const name = Object.keys(MODULES).find((one) => one.startsWith(`${what}-`) && MODULES[one].formats.includes(format.split(':')[0]));
    if (!name) throw new Error(`cadmpeg isn't built to ${what} ${format}`);
    return name;
}
