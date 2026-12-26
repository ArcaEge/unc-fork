// Reads and meshes a Parasolid file off the page's own thread: shapes.js is
// the page's side.

import { readable } from '../../core/errors.js';
import { ready } from '../../kernels/module.js';
import { readShapes } from './shapes.js';

let shapes = null;

onmessage = async ({ data }) => {
    const { id, kind, k } = data;
    try {
        await ready();
        if (kind === 'open') {
            shapes = readShapes(data.bytes, data.schema);
            postMessage({ id, contents: shapes.contents });
        }
        if (kind === 'body') {
            const body = shapes.body(k);
            postMessage({ id, body }, [body.triangles, body.normals, body.faceStarts, body.edges, body.edgeStarts].map((list) => list.buffer));
        }
        if (kind === 'shape') {
            const shape = shapes.shape(k);
            postMessage({ id, shape }, shape ? [shape.buffer] : []);
        }
    } catch (error) {
        postMessage({ id, error: readable(error).message });
    }
};
