// unc's module when more than half of its memory is in use. (By itself, since
// the module is one for all that runs in the same place.)

import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnc } from '../src/index.js';
import { exportsOf, ready } from '../src/kernels/module.js';
import { schemaText } from '../src/kernels/parasolid-schema.js';
import { parasolidBox } from './files.js';
import { mesher } from './occt.js';

test('what is past 2 GB in the memory is found', async () => {
    await ready();
    const { memory, bytes } = exportsOf();
    // (Room that nothing has written to takes none of the computer's.)
    memory.grow(2 ** 15);
    assert.ok(bytes(1 << 20) >= 2 ** 31);
    const design = await createUnc({ mesher }).open(parasolidBox([0.01, 0.02, 0.03], { schema: schemaText(null) }), { name: 'box.x_t' });
    const bodies = design.components.flatMap((component) => component.bodies);
    assert.ok(Math.abs(design.properties(bodies).volume - 6) < 1e-4);
});
