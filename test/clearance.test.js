// The gaps between two parts. All made up, in centimetres.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createUnc, measure } from '../src/index.js';

await createUnc().ready();

// A body from faces, each a list of flat pieces given by their corners, facing out.
const body = (faces, more = {}) => {
    const triangles = [];
    const faceStarts = [];
    for (const face of faces) {
        faceStarts.push(triangles.length / 9);
        for (const [a, ...rest] of face) for (let k = 0; k + 1 < rest.length; k++) triangles.push(...a, ...rest[k], ...rest[k + 1]);
    }
    return { triangles: Float32Array.from(triangles), faceStarts: Uint32Array.from(faceStarts), ...more };
};
const box = ([x0, y0, z0], [x1, y1, z1]) => {
    const p = (k) => [k & 1 ? x1 : x0, k & 2 ? y1 : y0, k & 4 ? z1 : z0];
    return body([[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].map((side) => [side.map(p)]));
};
const ring = (n, radius, z, [cx, cy] = [0, 0], turn = 0) => Array.from({ length: n + 1 }, (_, k) => {
    const angle = ((k % n) / n) * 2 * Math.PI + turn;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle), z];
});
const strip = (low, high) => low.slice(1).map((_, k) => [low[k], low[k + 1], high[k + 1], high[k]]);
const back = (pieces) => pieces.map((piece) => [...piece].reverse());
// A round peg, and a round block with a round hole through it.
const peg = (radius, { n = 24, low = -1, high = 1, centre, turn } = {}) => {
    const [a, b] = [ring(n, radius, low, centre, turn), ring(n, radius, high, centre, turn)];
    return body([strip(a, b), [a.slice(1).reverse()], [b.slice(1)]]);
};
const block = (radius, { n = 16, outer = 2, halves = false } = {}) => {
    const [a, b, c, d] = [ring(n, radius, -0.8), ring(n, radius, 0.8), ring(n, outer, -0.8), ring(n, outer, 0.8)];
    const hole = back(strip(a, b));
    return body([...(halves ? [hole.slice(0, n / 2), hole.slice(n / 2)] : [hole]), strip(c, d), back(strip(c, a)).map((p) => [...p].reverse()).map((p) => [...p].reverse()), back(strip(b, d)).map((p) => [...p].reverse()).map((p) => [...p].reverse())]);
};
const near = (got, wanted, by = 2e-5) => assert.ok(Math.abs(got - wanted) < by, `${got}, not ${wanted}`);
const flats = ({ sides }) => Object.fromEntries(sides.filter(({ kind }) => kind === 'flat').map((side) => [side.direction.map((v) => Math.round(v)).join(), side.smallest.gap]));

test('a block in a slot has a gap on each side it faces', () => {
    // A U of three boxes that touch: 0.02 left, 0.03 right and 0.01 under.
    const slot = [box([-2, -1, -1], [2, 1, 0]), box([-2, -1, 0], [-1.02, 1, 2]), box([1.03, -1, 0], [2, 1, 2])];
    const found = measure.clearance([box([-1, -0.5, 0.01], [1, 0.5, 3])], slot, { within: 0.03 });
    const gaps = flats(found);
    assert.deepEqual(Object.keys(gaps).sort(), ['-1,0,0', '0,0,-1', '1,0,0']);
    near(gaps['-1,0,0'], 0.02);
    near(gaps['1,0,0'], 0.03);
    near(gaps['0,0,-1'], 0.01);
    assert.equal(found.inner, 0);
    near(found.gap, 0.01);
    // The points are on the parts they are said to be on.
    near(found.pair[0][2], 0.01);
    near(found.pair[1][2], 0);
    // The other way round it is the same, seen from the same part.
    const turned = measure.clearance(slot, [box([-1, -0.5, 0.01], [1, 0.5, 3])]);
    assert.equal(turned.inner, 1);
    near(flats(turned)['-1,0,0'], 0.02);
    near(turned.pair[0][2], 0);
});

test('a peg in its hole is measured as round, however few sides it is drawn with', () => {
    // The hole's 16 sides cut 0.0096 into it, and the gap is 0.005.
    const found = measure.clearance([peg(0.495, { turn: 0.1 })], [block(0.5)], { within: 0.03 });
    assert.deepEqual(found.sides.map(({ kind }) => kind), ['round']);
    const [side] = found.sides;
    near(side.smallest.gap, 0.005);
    near(side.largest.gap, 0.005);
    near(side.diameters[0], 0.99);
    near(side.diameters[1], 1);
    // Nothing is said to overlap.
    for (const { gaps } of found.close) { assert.ok(gaps.length > 0); assert.ok(gaps.every((gap) => gap > 0.0049), String(Math.min(...gaps))); }
});

test('a peg off its middle has a tightest and a widest side', () => {
    const { sides: [side], ...found } = measure.clearance([peg(0.48, { centre: [0.01, 0] })], [block(0.5, { halves: true })]);
    assert.equal(found.sides, undefined);
    assert.equal(side.kind, 'round');
    near(side.smallest.gap, 0.01, 1e-4);
    near(side.largest.gap, 0.03, 1e-4);
    assert.ok(side.smallest.pair[0][0] > 0.45 && side.largest.pair[0][0] < -0.4);
});

test('the head of a peg that rests on the hole is no part of the gap round it', () => {
    const [shaft, head] = [peg(0.48, { low: -0.8, high: 0.8 }), peg(0.9, { low: 0.8, high: 1 })];
    // One body of the two, as they share no more than a flat side.
    const stepped = { triangles: Float32Array.from([...shaft.triangles, ...head.triangles]), faceStarts: [...shaft.faceStarts, ...head.faceStarts.map((k) => k + shaft.triangles.length / 9)] };
    const { sides } = measure.clearance([stepped], [block(0.5)]);
    assert.deepEqual(sides.map(({ kind }) => kind), ['flat', 'round']);
    near(sides[1].smallest.gap, 0.02);
    near(sides[1].largest.gap, 0.02);
});

test('a peg too big for its hole overlaps', () => {
    const found = measure.clearance([peg(0.51)], [block(0.5)], { within: 0.03 });
    near(found.gap, -0.01);
    near(found.sides[0].largest.gap, -0.01);
    assert.ok(found.close[0].gaps.some((gap) => gap < -0.009));
    // Blocks that overlap say how deep, and one wholly inside another is all overlap.
    near(flats(measure.clearance([box([0, 0, 0], [1, 1, 1])], [box([0.95, -1, -1], [3, 2, 2])]))['1,0,0'], -0.05);
    const inside = measure.clearance([box([1, 1, 1], [2, 2, 2])], [box([0, 0, 0], [3, 3, 3])], { within: 0.03 });
    assert.ok(inside.close[0].gaps.length > 0 && inside.close[0].gaps.every((gap) => gap < 0));
});

test('the far wall of an open round slot is as far as it is', () => {
    // The left half of a round hole, looked into from the right.
    const n = 32;
    const half = (z) => ring(n, 0.5, z, [0, 0], Math.PI / 2).slice(0, n / 2 + 1);
    const [a, b] = [half(-1), half(1)];
    const outer = (z) => [[0, 0.5, z], [0, 1, z], [-1, 1, z], [-1, -1, z], [0, -1, z], [0, -0.5, z]];
    const [c, d] = [outer(-1), outer(1)];
    const cap = (inner, [, p, q, r, s]) => [[p, q, ...inner.slice(0, n / 4 + 1).reverse()], [r, s, ...inner.slice(n / 4).reverse()], [q, r, inner[n / 4]]];
    const slot = body([back(strip(a, b)), strip(c, d), cap(b, d), back(cap(a, c))]);
    const { sides, gap } = measure.clearance([box([1, -0.1, -0.5], [2, 0.1, 0.5])], [slot]);
    // (Its corners are what is nearest.)
    near(gap, Math.hypot(1, 0.4));
    assert.ok(sides.every(({ smallest }) => smallest.gap > 0.9), JSON.stringify(sides));
    assert.ok(sides.some(({ largest }) => Math.abs(largest.gap - 1.5) < 0.03), JSON.stringify(sides));
});

test('a curve that the file only has as flat pieces is one side', () => {
    const facets = ({ triangles }) => ({ triangles, faceStarts: Uint32Array.from({ length: triangles.length / 9 }, (_, k) => k) });
    const { sides } = measure.clearance([facets(peg(0.47, { n: 32 }))], [facets(block(0.5, { n: 32 }))]);
    assert.deepEqual(sides.map(({ kind, diameters }) => [kind, diameters]), [['round', null]]);
    near(sides[0].smallest.gap, 0.03, 1e-3);
    // Six sides are six sides.
    assert.equal(measure.clearance([peg(0.47, { n: 6 })], [block(0.5, { n: 6 })]).sides.length, 1);
    assert.equal(measure.clearance([facets(peg(0.47, { n: 6 }))], [facets(block(0.5, { n: 6 }))]).sides.length, 6);
});

test('parts that touch have no gap, and are not said to overlap', () => {
    for (const parts of [[[box([0, 0, 0], [1, 1, 1])], [box([1, 0, 0], [2, 1, 1])]], [[peg(0.5, { turn: 0.07 })], [block(0.5)]]]) {
        const found = measure.clearance(...parts, { within: 0.01 });
        near(found.gap, 0);
        for (const { gaps } of found.close) assert.ok(gaps.every((gap) => gap > -2e-5), String(Math.min(...gaps)));
    }
});

test('a round part that rests on a flat one touches it along a line', () => {
    // A bar of 1 across lying on a plate, drawn so that no corner is at the bottom.
    const bar = peg(0.5, { n: 20, turn: 0.05 });
    const lying = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0.5, 1];
    const found = measure.clearance([{ ...bar, matrix: lying }], [box([-3, -3, -1], [3, 3, 0])], { within: 0.03 });
    near(found.gap, 0, 1e-5);
    near(found.pair[0][0], 0, 0.01);
    for (const { points, gaps } of found.close) {
        // What is said to touch is a narrow strip under the bar, all along it.
        const strip = [];
        for (let t = 0; t < gaps.length; t += 3) if ([0, 1, 2].every((k) => Math.abs(gaps[t + k]) < 5e-4)) strip.push(points.subarray(t * 3, t * 3 + 9));
        const x = strip.flatMap((t) => [t[0], t[3], t[6]]);
        const y = strip.flatMap((t) => [t[1], t[4], t[7]]);
        assert.ok(x.length && Math.max(...x) < 0.05 && Math.min(...x) > -0.05, String([Math.min(...x), Math.max(...x)]));
        assert.ok(Math.max(...y) > 0.97 && Math.min(...y) < -0.97);
        // The rest is as far as it is.
        assert.ok(gaps.some((gap) => gap > 0.02 && gap < 0.03));
    }
});

test('only what is near is given to colour, with how near it is', () => {
    // A small foot over a big plate, 0.02 up: the plate is coloured under it alone.
    const { close: [foot, plate] } = measure.clearance([box([0, 0, 0.02], [1, 1, 1])], [box([-10, -10, -1], [10, 10, 0])], { within: 0.03 });
    const area = ({ points }) => measure.surfaceArea(points);
    assert.ok(Math.abs(area(plate) - 1.09) < 0.1, String(area(plate)));
    assert.ok(area(foot) > 0.99 && area(foot) < 1.3, String(area(foot)));
    near(Math.min(...plate.gaps), 0.02);
    assert.equal(plate.points.length, plate.gaps.length * 3);
    // None where nothing is asked for, or nothing is near.
    assert.equal(measure.clearance([box([0, 0, 0.02], [1, 1, 1])], [box([-10, -10, -1], [10, 10, 0])]).close[0].gaps.length, 0);
});

test('parts that face nowhere still have a closest place', () => {
    const { gap, sides, pair } = measure.clearance([box([0, 0, 0], [1, 1, 1])], [box([1.3, 1.4, 0], [2, 2, 1])]);
    near(gap, 0.5);
    assert.equal(sides.length, 0);
    near(pair[0][0], 1);
    near(pair[1][1], 1.4);
});

test('bodies are measured where they have been put', () => {
    // A quarter turn about z and a move.
    const matrix = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1];
    const told = [{ kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 0.5 }, null, null, null];
    const { sides: [side] } = measure.clearance([peg(0.49, { centre: [5, 0] })], [{ ...block(0.5), faceSurfaces: told, matrix }]);
    near(side.smallest.gap, 0.01);
    near(side.largest.gap, 0.01);
    // A surface that isn't the face's own is not believed.
    const wrong = measure.clearance([peg(0.49)], [{ ...block(0.5), faceSurfaces: [{ ...told[0], radius: 0.7 }] }]);
    near(wrong.sides[0].smallest.gap, 0.01);
});

test('meshes with nothing in them, holes or numbers that are not any', () => {
    const empty = { triangles: new Float32Array(0), faceStarts: [] };
    const cube = box([0, 0, 0], [1, 1, 1]);
    assert.deepEqual(measure.clearance([empty], [cube], { within: 1 }).gap, null);
    assert.deepEqual(measure.clearance([], [], { within: 1 }).sides, []);
    const broken = { ...cube, triangles: cube.triangles.map((v, k) => (k < 9 ? NaN : v)) };
    near(measure.clearance([broken], [box([1.1, 0, 0], [2, 1, 1])], { within: 1 }).gap, 0.1);
    // An open sheet has no inside, whichever way it faces.
    const sheet = { triangles: Float32Array.from([1.1, -3, -3, 1.1, 3, -3, 1.1, 0, 5]), faceStarts: [0] };
    const { close } = measure.clearance([cube], [sheet], { within: 0.2 });
    assert.ok(close.every(({ gaps }) => gaps.every((gap) => gap >= 0)));
});

test('many parts are measured with all that are near them', async () => {
    // Four in a row, 0.01 apart, in, 0.02 into the next, and one far away.
    const parts = [box([0, 0, 0], [1, 1, 1]), box([1.01, 0, 0], [2, 1, 1]), box([1.98, 0, 0], [3, 1, 1]), box([9, 0, 0], [10, 1, 1]), { triangles: new Float32Array(0), faceStarts: [] }].map((one) => [one]);
    const all = async (options) => {
        const pairs = {};
        let last = 0;
        for await (const { done, one, two, found } of measure.clearances(parts, options)) {
            assert.ok(done > last);
            last = done;
            if (found) pairs[`${one},${two}`] = found;
        }
        assert.ok(last === 1 || last === 0);
        return pairs;
    };
    const pairs = await all();
    assert.deepEqual(Object.keys(pairs).sort(), ['0,1', '1,2']);
    near(pairs['0,1'].gap, 0.01);
    near(pairs['1,2'].gap, -0.02);
    assert.ok(pairs['0,1'].close.every(({ gaps }) => gaps.length > 0));
    // One of them with the rest, or only some.
    assert.deepEqual(Object.keys(await all({ only: (one, two) => one === 0 || two === 0 })), ['0,1']);
    // Those further apart are measured where that is asked for.
    near((await all({ reach: Infinity, within: 0 }))['2,3'].gap, 6);
    // Stopping halfway leaves nothing behind that the next would trip over.
    for await (const { found } of measure.clearances(parts)) { assert.ok(found); break; }
    assert.equal(Object.keys(await all()).length, 2);
    assert.deepEqual(await all({ only: () => false }), {});
});

test('an assembly is measured by six workers at most, with two cores left and one on a phone', async (t) => {
    const was = { Worker: globalThis.Worker, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
    t.after(() => {
        globalThis.Worker = was.Worker;
        if (was.navigator) Object.defineProperty(globalThis, 'navigator', was.navigator); else delete globalThis.navigator;
    });
    const row = Array.from({ length: 10 }, (_, k) => [box([k * 1.01, 0, 0], [k * 1.01 + 1, 1, 1])]);
    const crewOn = async (navigator) => {
        const made = [];
        // (Each fails at once, so the page measures and the next run starts afresh.)
        globalThis.Worker = class { constructor() { made.push(this); } postMessage({ id }) { if (id) setTimeout(() => this.onerror({})); } terminate() {} };
        Object.defineProperty(globalThis, 'navigator', { value: navigator, configurable: true });
        const fresh = await import(`../src/measure/clearances.js?${JSON.stringify(navigator)}`);
        let found = 0;
        for await (const one of fresh.clearances(row)) { if (!found) made.first = made.length; found += Boolean(one.found); }
        assert.equal(found, 9);
        return made.first;
    };
    assert.equal(await crewOn({ hardwareConcurrency: 16 }), 6);
    assert.equal(await crewOn({ hardwareConcurrency: 6 }), 4);
    assert.equal(await crewOn({ hardwareConcurrency: 8, maxTouchPoints: 5 }), 1);
});

test('parts that cross or hold each other are near, whatever their corners are', async () => {
    const near = async (...parts) => { for await (const { found } of measure.clearances(parts.map((one) => [one]), { within: 0.001 })) return Boolean(found); return false; };
    // A long bar through the middle of a wide plate: no corner or edge is near.
    assert.equal(await near(box([-1, -1, -50], [1, 1, 50]), box([-50, -50, -0.5], [50, 50, 0.5])), true);
    assert.equal(await near(box([-1, -1, -1], [1, 1, 1]), box([-9, -9, -9], [9, 9, 9])), true);
    // A peg well clear of its hole's wall isn't, though the boxes cross.
    assert.equal(await near(peg(0.3), block(0.5)), false);
});

test('colours that only change at some gaps are as right there', () => {
    const steps = [0.005, 0.01, 0.03];
    const lying = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0.5, 1];
    const parts = [[{ ...peg(0.5, { n: 40 }), matrix: lying }], [box([-3, -3, -1], [3, 3, 0])]];
    // How much of the plate is nearer than each.
    const areas = (options) => {
        const { close: [, { points, gaps }] } = measure.clearance(...parts, { within: 0.03, ...options });
        return [steps.map((step) => {
            const inside = [];
            for (let t = 0; t < gaps.length; t += 3) if ((gaps[t] + gaps[t + 1] + gaps[t + 2]) / 3 < step) inside.push(...points.subarray(t * 3, t * 3 + 9));
            return measure.surfaceArea(Float32Array.from(inside));
        }), gaps.length];
    };
    const [[fine, many], [coarse, fewer]] = [areas({}), areas({ steps })];
    assert.ok(fewer < many, `${fewer} of ${many}`);
    fine.forEach((area, k) => assert.ok(Math.abs(area - coarse[k]) < area * 0.1, `${steps[k]}: ${area} and ${coarse[k]}`));
});

test('colours end where the gap does, however coarsely a part is drawn or cut up', async () => {
    const steps = [-5e-4, 5e-4, 0.0095, 0.0295, 0.0495];
    const area = (one, from, to) => {
        const inside = [];
        for (let t = 0; t < one.gaps.length; t += 3) {
            const gap = (one.gaps[t] + one.gaps[t + 1] + one.gaps[t + 2]) / 3;
            if (gap >= from && gap < to) inside.push(...one.points.subarray(t * 3, t * 3 + 9));
        }
        return [measure.surfaceArea(Float32Array.from(inside)), inside];
    };
    const colours = async (one, two) => {
        for await (const { found } of measure.clearances([[one], [two]], { within: 0.0495, steps, detail: 0.05 })) return found.close;
        return null;
    };
    // Two round parts, one on top of the other, whose flat sides don't line up.
    for (const close of await colours(peg(1, { n: 24, low: 0, high: 2 }), peg(1, { n: 19, low: -2, high: 0, turn: 0.1 }))) {
        assert.equal(area(close, -Infinity, -5e-4)[0], 0, 'nothing overlaps');
        const [size, touching] = area(close, -5e-4, 5e-4);
        assert.ok(size > 2.9 && size < 3.16, `they touch over ${size}`);
        assert.ok(touching.every((v, k) => k % 3 < 2 || Math.abs(v) < 8e-4), 'the walls only touch at their feet');
        // All else is a band on the wall, as high as the gap is.
        const [wall] = area(close, 5e-4, Infinity);
        near(wall, 0.049 * 2 * Math.PI, 0.03);
    }
    // A shaft that fills its hole, and comes out of it on both sides.
    const [shaft] = await colours(peg(0.5, { n: 24 }), block(0.5));
    const [, touching] = area(shaft, -5e-4, 5e-4);
    const heights = touching.filter((_, k) => k % 3 === 2).map(Math.abs);
    near(Math.max(...heights), 0.8, 2e-3);
    near(measure.surfaceArea(Float32Array.from(touching)), 1.6 * Math.PI, 0.05);
});

test('a part that is a little way into another touches it only along the edges of that', async () => {
    const steps = [-5e-4, 5e-4, 0.0095, 0.0295, 0.0495];
    // A bar that lies in a plate, 0.002 deep, along its whole length and a bit askew.
    const [radius, deep, length] = [0.5, 0.002, 2];
    const [c, s] = [Math.cos(0.3), Math.sin(0.3)];
    const lying = [-s, c, 0, 0, 0, 0, 1, 0, c, s, 0, 0, 0, 0, radius - deep, 1];
    // How far from its middle line the plate is as near as that.
    const out = (gap) => Math.sqrt((radius + gap) ** 2 - (radius - deep) ** 2);
    const [inner, outer] = [out(-5e-4), out(5e-4)];
    for (const detail of [0.05, 0.1, 0.2]) {
        for await (const { found } of measure.clearances([[{ ...peg(radius, { n: 40 }), matrix: lying }], [box([-3, -3, -1], [3, 3, 0])]], { within: 0.0495, steps, detail })) {
            const { points, gaps } = found.close[1];
            const colours = { in: [], touching: [] };
            for (let t = 0; t < gaps.length; t += 3) {
                const gap = (gaps[t] + gaps[t + 1] + gaps[t + 2]) / 3;
                if (gap < 5e-4) colours[gap < -5e-4 ? 'in' : 'touching'].push(...points.subarray(t * 3, t * 3 + 9));
            }
            const area = (corners) => measure.surfaceArea(Float32Array.from(corners));
            near(area(colours.in), 2 * inner * length, 0.01);
            near(area(colours.touching), 2 * (outer - inner) * length, 0.01);
            // (Near the bar's ends, the nearest way out of it is through those.)
            for (let k = 0; k < colours.touching.length; k += 3) {
                const [x, y] = colours.touching.slice(k, k + 2);
                const [across, along] = [Math.abs(c * y - s * x), Math.abs(c * x + s * y)];
                assert.ok(along > length / 2 - 0.01 || (across > inner - 0.002 && across < outer + 0.002), `${across} from the middle at ${along}, with ${detail}`);
            }
        }
    }
});

test('a countersink drawn from rim to rim is a cone, not the ball through both rims', () => {
    // From 0.5 to 1 wide over 0.5, and a screw's head 0.01 above it all round.
    const cone = (r0, r1, z0, z1, flip) => { const pieces = strip(ring(24, r0, z0), ring(24, r1, z1)); return flip ? back(pieces) : pieces; };
    const sink = body([cone(0.5, 1, 0, 0.5, true), strip(ring(24, 1, 0.5), ring(24, 2, 0.5)).map((p) => [...p].reverse())]);
    const lift = 0.01 * Math.SQRT2;
    const head = body([cone(0.5, 1, lift, 0.5 + lift, false), [ring(24, 1, 0.5 + lift).slice(1)], [ring(24, 0.5, lift).slice(1).reverse()]]);
    const found = measure.clearance([head], [sink]);
    near(found.gap, 0.01, 1e-4);
});
