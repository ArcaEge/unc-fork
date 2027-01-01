// DWG drawings (src/formats/dwg/). The made-up one is in the oldest form that
// can be read, AutoCAD 1.4's, as the later ones take far more to write.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnc } from '../src/index.js';

const unc = createUnc();
const round = (value) => Math.round(value * 1e4) / 1e4;
const span = ({ lines }, axis) => { const list = Array.from(lines).filter((_, k) => k % 3 === axis); return [Math.min(...list), Math.max(...list)].map(round); };

// Things drawn, each as its number in the file and what follows: a list's whole
// numbers go in two bytes, `real` ones in eight, and text after its length.
const real = (...values) => ({ values });
function dwg(things, colour = 7) {
    const out = [];
    const put = (size, set, value) => { const own = new DataView(new ArrayBuffer(size)); own[set](0, value, true); out.push(...new Uint8Array(own.buffer)); };
    const whole = (...values) => { for (const value of values) put(2, 'setInt16', value); };
    const reals = (...values) => { for (const value of values) put(8, 'setFloat64', value); };
    const write = (one) => {
        if (typeof one === 'string') { whole(one.length); out.push(...new TextEncoder().encode(one)); } else if (one.values) reals(...one.values);
        else whole(one);
    };
    out.push(...new TextEncoder().encode('AC1.40'), 0, 0, 0, 0, 0, 0);
    // Where it starts, how long it is, how many things it has, and what they span.
    reals(0, 0, 0);
    const size = out.length;
    put(4, 'setUint32', 0);
    whole(things.length);
    reals(0, 0, 0, 10, 10, 0, 0, 0, 10, 10, 5, 5, 0, 10);
    whole(0); reals(1); whole(0); reals(1); whole(0, 1, 1); reals(1, 1); whole(1, 7);
    for (let k = 0; k < 128; k++) whole(colour);
    reals(1, 1); whole(2, 4, 0, 0, 0); reals(0, 0, 0, 0);
    for (const [kind, ...rest] of things) { whole(kind, 1); rest.forEach(write); }
    const file = new Uint8Array(out);
    new DataView(file.buffer).setUint32(size, file.length, true);
    return file;
}
const LINE = 1; const CIRCLE = 3; const TEXT = 7; const SOLID = 11; const BLOCK = 12; const END = 13; const INSERT = 14;

test('draws a DWG\'s lines layer by layer, and blocks where they are put', async () => {
    const design = await unc.open(dwg([
        [BLOCK, 'PEG', real(1, 0)], [LINE, real(1, 0, 3, 0)], [CIRCLE, real(1, 0, 1)], [END],
        [LINE, real(0, 0, 10, 0)],
        // Twice as large, a quarter turn round, at 10, 5.
        [INSERT, 'PEG', real(10, 5, 2, 2, Math.PI / 2)],
        [SOLID, real(0, 0, 1, 0, 0, 1, 1, 1)],
        [TEXT, real(0, 0, 1, 0), 'HELLO'],
    ], 1), { name: 'plan.dwg' });
    assert.equal(design.flat, true);
    assert.equal(design.sketchFolder, 'Layers');
    const [{ sketches, bodies }] = design.components;
    assert.equal(bodies.length, 0);
    assert.deepEqual(sketches.map(({ name, color }) => [name, color]), [['0', 0xff0000]]);
    const [one] = sketches;
    const scale = span(one, 0)[1] / 12;
    assert.deepEqual(span(one, 0), [0, round(12 * scale)]);
    assert.deepEqual(span(one, 1), [0, round(9 * scale)]);
    // A line, the block's two, and the four sides of what is filled.
    assert.equal(one.lineStarts.length, 7);
    assert.deepEqual(design.details, [['Not drawn', '1 text or dimension']]);
});

test('says when a DWG has nothing to draw, or is damaged', async () => {
    await assert.rejects(unc.open(dwg([[TEXT, real(0, 0, 1, 0), 'HELLO']]), { name: 'plan.dwg' }), /only text and dimensions/);
    const damaged = new Uint8Array(4096);
    damaged.set(new TextEncoder().encode('AC1032'));
    await assert.rejects(unc.open(damaged, { name: 'plan.dwg' }), /damaged/);
});
