// Somewhere for cadmpeg to work: a worker, or in place where there are none.
// It never gives memory back, so whoever asks for one closes it when done.

import { workerClient } from '../core/worker-client.js';
import { cadmpeg } from './cadmpeg.js';

const CALLS = ['write', 'open', 'drawn', 'shape', 'picture'];

// What the module of that name gives, each with a promise for its answer, and
// `close`.
export async function cadmpegRoom(name) {
    const worker = workerClient(() => new Worker(new URL('./cadmpeg-worker.js', import.meta.url), { type: 'module' }));
    if (!worker.available) {
        const module = await cadmpeg(name);
        return { ...Object.fromEntries(CALLS.map((what) => [what, async (...given) => module[what](...given)])), close() {} };
    }
    return { ...Object.fromEntries(CALLS.map((what) => [what, async (...given) => (await worker.ask({ name, what, given })).answer])), close: () => worker.stop() };
}
