// Reads and meshes a Parasolid file off the page's own thread: shapes.js is
// the page's side.

import { readable } from '../../core/errors.js';
import { memorySize, moduleShared, ready, readyLike } from '../../kernels/module.js';
import { readShapes, shapesOf } from './shapes.js';

let shapes = null;

onmessage = async ({ data }) => {
    const { id, kind, k, piece } = data;
    try {
        if (kind === 'like') {
            readyLike(data.like);
            shapes = shapesOf(data.file);
            postMessage({ id });
        }
        await ready();
        if (kind === 'open') {
            shapes = readShapes(data.bytes, data.schema);
            postMessage({ id, contents: shapes.contents, size: memorySize() });
        }
        if (kind === 'share') {
            const like = moduleShared();
            postMessage({ id, like, file: shapes.file }, [like.memory]);
        }
        if (kind === 'body') {
            const body = shapes.body(k, piece);
            postMessage({ id, body }, [body.triangles, body.normals, body.faceStarts, body.edges, body.edgeStarts, body.edgeNodes].map((list) => list.buffer));
        }
        if (kind === 'shape') {
            const shape = shapes.shape(k);
            postMessage({ id, shape }, shape ? [shape.buffer] : []);
        }
    } catch (error) {
        postMessage({ id, error: readable(error).message });
    }
};
