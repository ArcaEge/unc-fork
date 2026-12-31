// Measures pairs of parts one after another, keeping a part for as long as more
// is asked of it: in a worker (clearance-worker.js), or in place where there
// are none.

import { clearanceOf, clearancePart } from '../kernels/shared.js';
import { sorted } from './clearance.js';

export function keeper() {
    const parts = new Map();
    const drop = (keys) => {
        for (const key of keys) { parts.get(key)?.drop(); parts.delete(key); }
    };
    return {
        drop,
        // `take` has the parts that are new here, by their keys, and `boxes` what
        // boxOf gives of the two.
        measure({ take, one, two, boxes, options }) {
            for (const [key, bodies] of take) parts.set(key, clearancePart(bodies));
            const found = clearanceOf(parts.get(one), parts.get(two), options);
            return found && sorted(found, ...boxes);
        },
    };
}
