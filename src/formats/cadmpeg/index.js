// The files of other CAD programs that cadmpeg reads
// (https://github.com/cadmpeg/cadmpeg): finished shapes, as each program saved
// them. How much of one it knows differs from format to format, and
// docs/formats.md says which it can only tell apart so far.

import { named } from '../../core/bodies.js';
import { readWithCadmpeg } from './read.js';

const native = (label, formats) => ({ label, tier: 'native', formats });
const assembly = (label, formats) => ({ label, tier: 'assembly', formats });
const exchange = (label, formats) => ({ label, tier: 'exchange', formats });
const mesh = (label, formats) => ({ label, tier: 'mesh', formats });
// Those that seldom have a shape to draw, or whose extension means other things
// too, never come before a file beside them that does.
const seldom = (label, formats) => ({ label, tier: 'secondary', formats });

// By extension, with cadmpeg's names for what such a file can be.
const KINDS = {
    '.ipt': native('Inventor', 'inventor'),
    '.iam': assembly('Inventor assembly', 'inventor'),
    '.catpart': native('CATIA', 'catia'),
    '.catproduct': assembly('CATIA assembly', 'catia'),
    // NX and Creo both use it.
    '.prt': native('NX or Creo', 'nx,creo'),
    '.par': native('Solid Edge', 'solidedge'),
    '.psm': native('Solid Edge sheet metal', 'solidedge'),
    '.asm': seldom('Solid Edge or Creo assembly', 'solidedge,creo'),
    '.dft': seldom('Solid Edge drawing', 'solidedge'),
    '.3dm': native('Rhino', 'rhino'),
    '.ics': native('IronCAD', 'ironcad'),
    '.ad_prt': native('Alibre Design', 'alibre'),
    '.ad_asm': assembly('Alibre Design assembly', 'alibre'),
    '.shapr': native('Shapr3D', 'shapr3d'),
    '.sc': seldom('SolidCraft', 'solidcraft'),
    '.solidcraft': native('SolidCraft', 'solidcraft'),
    '.onshape-bundle': native('Onshape', 'onshape'),
    '.z3': seldom('ZW3D', 'zw3d'),
    '.z3prt': seldom('ZW3D', 'zw3d'),
    '.z3asm': seldom('ZW3D assembly', 'zw3d'),
    '.skp': native('SketchUp', 'skp'),
    '.skb': seldom('SketchUp backup', 'skp'),
    '.rvt': seldom('Revit', 'rvt'),
    '.rfa': seldom('Revit family', 'rvt'),
    '.vwx': seldom('Vectorworks', 'vwx'),
    '.dwg': seldom('DWG', 'dwg'),
    '.sat': exchange('ACIS', 'sat'),
    '.sab': exchange('ACIS', 'sat'),
    '.smt': exchange('Autodesk shape', 'sat'),
    '.smb': exchange('Autodesk shape', 'sat'),
    '.stpz': exchange('STEP', 'step'),
    '.stpa': exchange('STEP', 'step'),
    '.pvz': exchange('Creo View', 'pvz'),
    '.eprt': exchange('eDrawings', 'edrawings'),
    '.easm': assembly('eDrawings assembly', 'edrawings'),
    '.edrw': seldom('eDrawings drawing', 'edrawings'),
    '.jt': exchange('JT', 'jt'),
    '.prc': seldom('PRC', 'prc'),
    '.usd': mesh('OpenUSD', 'usd'),
    '.usda': mesh('OpenUSD', 'usd'),
    '.usdc': mesh('OpenUSD', 'usd'),
    '.usdz': mesh('OpenUSD', 'usd'),
};

export const cadmpeg = {
    id: 'cadmpeg',
    extensions: Object.fromEntries(Object.entries(KINDS).map(([extension, { label, tier }]) => [extension, { label, tier }])),
    // (`formats` is for a format that has cadmpeg read one of its own files.)
    async open({ buffer, extension, name, formats = KINDS[extension].formats, label = KINDS[extension].label }, ctx) {
        return named(await readWithCadmpeg(buffer, { label, formats, name }, ctx), name);
    },
    // What reads a file of that extension, for a part of an assembly.
    formatsOf: (extension) => KINDS[extension]?.formats || null,
};
