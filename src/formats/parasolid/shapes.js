// A Parasolid file's shapes, read and meshed by the WebAssembly module: in a
// worker (worker.js), or in place where there are none.

import { workerClient } from '../../core/worker-client.js';
import { closeParasolid, openTransmit, parasolidShape, transmitBody } from '../../kernels/parasolid.js';
import { schemaText } from '../../kernels/parasolid-schema.js';

export function readShapes(bytes, schema) {
    const { file, ...contents } = openTransmit(bytes, schemaText(schema));
    return { contents, body: (k) => transmitBody(file, k), shape: (k) => parasolidShape(file, 0, k), close: () => closeParasolid(file) };
}

// The same, each with a promise for its answer.
export async function openShapes(bytes, schema) {
    const worker = workerClient(() => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }));
    if (!worker.available) {
        const shapes = readShapes(bytes, schema);
        return { ...shapes, body: async (k) => shapes.body(k), shape: async (k) => shapes.shape(k) };
    }
    try {
        const { contents } = await worker.ask({ kind: 'open', bytes, schema });
        return {
            contents,
            body: async (k) => (await worker.ask({ kind: 'body', k })).body,
            shape: async (k) => (await worker.ask({ kind: 'shape', k })).shape,
            close: () => worker.stop(),
        };
    } catch (error) {
        worker.stop();
        throw error;
    }
}
