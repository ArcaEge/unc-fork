// DWG drawings, AutoCAD's own, which most other CAD programs save too.

import { named } from '../../core/bodies.js';
import { readDwg } from './read.js';

export const dwg = {
    id: 'dwg',
    extensions: { '.dwg': { label: 'DWG', tier: 'secondary' } },
    async open({ buffer, name }, ctx) {
        return named(await readDwg(buffer, name, ctx), name);
    },
};
