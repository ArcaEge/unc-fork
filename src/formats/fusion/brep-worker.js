// Reads a Fusion file's exact geometry (brep.js) off the page's own
// thread, so that the preview stays responsive while it works: given the
// .smbh file's bytes, it posts back every body's triangles and faces. Or it is
// given them to `look` at, posts back what the bodies are made from, and meshes
// them if it is then told to.

import { ready } from '../../kernels/module.js';
import { lookAtBrep, readBrepBodies } from './brep.js';

// The handler is set at once and each message waits for the WebAssembly
// module: a worker that waited for it at the top would drop the messages it
// is sent meanwhile, and the first ask would never be answered.

let looking = null;

onmessage = async ({ data }) => {
    try {
        await ready();
        if (data.look) {
            looking?.done();
            looking = null;
            looking = lookAtBrep(new Uint8Array(data.look));
            postMessage({ alike: looking.alike, numbers: looking.numbers });
            return;
        }
        const bodies = data.mesh ? looking.mesh() : readBrepBodies(new Uint8Array(data));
        const transfer = [];
        for (const body of bodies) {
            if (!body) continue;
            for (const key of ['triangles', 'normals', 'faceStarts', 'edges', 'edgeStarts']) {
                if (ArrayBuffer.isView(body[key])) transfer.push(body[key].buffer);
            }
        }
        postMessage({ bodies }, transfer);
    } catch (error) {
        postMessage({ error: String(error?.message || error) });
    }
};
