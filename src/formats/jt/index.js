// JT (ISO 14306), what Siemens' programs and much of the car industry pass
// assemblies around in: a tree of parts, and for each the triangles it is drawn
// with, packed tightly.
//
// The data structures are those of the JT File Format Reference, copyright
// Siemens Product Lifecycle Management Software Inc. (NOTICES.md).

import { named } from '../../core/bodies.js';
import { readJt } from './read.js';

export const jt = {
    id: 'jt',
    extensions: { '.jt': { label: 'JT', tier: 'exchange' } },
    async open({ buffer, name }, ctx) {
        return named(await readJt(new Uint8Array(buffer), name, ctx), name);
    },
};
