// Measures the gaps between parts off the page's own thread: clearances.js is
// the page's side.

import { readable } from '../core/errors.js';
import { ready } from '../kernels/module.js';
import { keeper } from './clearance-keeper.js';

const { measure, drop } = keeper();

onmessage = async ({ data: { id, kind, ...asked } }) => {
    if (kind === 'drop') { drop(asked.keys); return; }
    try {
        await ready();
        const found = measure(asked);
        postMessage({ id, found }, found ? found.close.flatMap(({ points, gaps }) => [points.buffer, gaps.buffer]) : []);
    } catch (error) {
        postMessage({ id, error: readable(error).message });
    }
};
