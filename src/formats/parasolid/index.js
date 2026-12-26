// Parasolid files, as text (.x_t) or binary (.x_b): the exact shapes that
// SolidWorks, NX, Solid Edge, Onshape and others are built on, and pass to each
// other. None has a history or sketches.

import { named } from '../../core/bodies.js';
import { readParasolid } from './read.js';

const kind = { label: 'Parasolid', tier: 'exchange' };

export const parasolid = {
    id: 'parasolid',
    // (The long ones are what Parasolid's makers call them, and NX used to.)
    extensions: { '.x_t': kind, '.x_b': kind, '.xmt_txt': kind, '.xmt_bin': kind },
    async open({ buffer, name }, { progress, signal, remember }) {
        return named(await readParasolid(buffer, { name, progress, signal, remember }), name);
    },
};
