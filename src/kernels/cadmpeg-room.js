// Somewhere for cadmpeg to work: a worker, or in place where there are none.
// It never gives memory back, so whoever asks for one closes it when done.

import { helpers, workerClient } from '../core/worker-client.js';
import { cadmpeg } from './cadmpeg.js';

const CALLS = ['write', 'open', 'glance', 'drawing', 'drawn', 'shape', 'picture', 'size'];
// How much memory the others like a room can take in all, in bytes. (Only some
// browsers say what there is, and 8 GB is the most that they own up to.)
const MOST = globalThis.navigator?.deviceMemory >= 8 ? 2 ** 31 : 2 ** 30;

const client = () => workerClient(() => new Worker(new URL('./cadmpeg-worker.js', import.meta.url), { type: 'module' }));
const callsOf = (worker, name) => ({
    ...Object.fromEntries(CALLS.map((what) => [what, async (...given) => (await worker.ask({ name, what, given })).answer])),
    close: () => worker.stop(),
});

// What the module of that name gives, each with a promise for its answer;
// `close`; and `others(join, wanted)`, which hands `join` more rooms with the same
// file open, one after another, while `wanted()` and as many as are worth having
// here. They close when it does.
export async function cadmpegRoom(name) {
    const worker = client();
    if (!worker.available) {
        const module = await cadmpeg(name);
        return { ...Object.fromEntries(CALLS.map((what) => [what, async (...given) => module[what](...given)])), others: async () => {}, close() {} };
    }
    const own = callsOf(worker, name);
    const more = [];
    return {
        ...own,
        async others(join, wanted) {
            const count = Math.min(helpers(), Math.floor(MOST / await own.size()));
            while (more.length < count && wanted()) {
                const { answer: like } = await worker.ask({ name, what: 'share', given: [] });
                const other = client();
                more.push(callsOf(other, name));
                await other.ask({ like }, [like.memory]);
                join(more.at(-1));
            }
        },
        close() {
            for (const other of more.splice(0)) other.close();
            own.close();
        },
    };
}
