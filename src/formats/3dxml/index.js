// 3DXML, what CATIA and 3DEXPERIENCE give a design to others in: a zip with
// where each part goes and a file of triangles for each part, or only the first
// of those with the others beside it.

import { named } from '../../core/bodies.js';
import { read3dxml } from './read.js';

export const threedxml = {
    id: '3dxml',
    extensions: { '.3dxml': { label: '3DXML', tier: 'mesh' } },
    async open({ buffer, name }, ctx) {
        return named(await read3dxml(new Uint8Array(buffer), ctx), name);
    },
};
