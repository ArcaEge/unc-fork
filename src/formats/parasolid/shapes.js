// A Parasolid file's shapes, read and meshed by the WebAssembly module: in a
// worker (worker.js), or in place where there are none.

import { helpers, workerClient } from '../../core/worker-client.js';
import { closeParasolid, openTransmit, parasolidShape, transmitBody } from '../../kernels/parasolid.js';
import { schemaText } from '../../kernels/parasolid-schema.js';

// How much memory the others like a worker can take in all.
const MOST = 1 << 30;

export function readShapes(bytes, schema) {
    const { file, ...contents } = openTransmit(bytes, schemaText(schema));
    return { ...shapesOf(file), contents, shape: (k) => parasolidShape(file, 0, k), close: () => closeParasolid(file) };
}

// Those of a file that the module has open.
export const shapesOf = (file) => ({ file, body: (k, piece) => transmitBody(file, k, piece) });

const client = () => workerClient(() => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }));
const bodyOf = (worker) => async (k, piece) => (await worker.ask({ kind: 'body', k, piece })).body;

// The same, each with a promise for its answer; and `others(join, wanted)`, which
// hands `join` what `body` is of more workers with the same file open, while
// `wanted()` and as many as are worth having here.
export async function openShapes(bytes, schema) {
    const worker = client();
    if (!worker.available) {
        const shapes = readShapes(bytes, schema);
        return { ...shapes, body: async (k, piece) => shapes.body(k, piece), shape: async (k) => shapes.shape(k), others: async () => {} };
    }
    const more = [];
    try {
        const { contents, size } = await worker.ask({ kind: 'open', bytes, schema });
        return {
            contents,
            body: bodyOf(worker),
            shape: async (k) => (await worker.ask({ kind: 'shape', k })).shape,
            async others(join, wanted) {
                const count = Math.min(helpers(), Math.floor(MOST / size));
                while (more.length < count && wanted()) {
                    const { like, file } = await worker.ask({ kind: 'share' });
                    const other = client();
                    more.push(other);
                    await other.ask({ kind: 'like', like, file }, [like.memory]);
                    join(bodyOf(other));
                }
            },
            close: () => { for (const one of [worker, ...more.splice(0)]) one.stop(); },
        };
    } catch (error) {
        worker.stop();
        throw error;
    }
}
