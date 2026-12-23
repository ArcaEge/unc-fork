import assert from 'node:assert/strict';
import { test } from 'node:test';
import { atOnce, inTurns, meanwhile, pace } from '../src/core/pace.js';

const wait = (time) => new Promise((resolve) => { setTimeout(resolve, time); });
const busy = (time) => { const until = Date.now() + time; while (Date.now() < until) { /* as a reader is */ } };

test('an opening is as far as its parts are, by their size, and never goes back', async () => {
    const told = [];
    const at = pace(new Map([['a', 300], ['b', 100]]), ({ stage, share }) => { assert.equal(stage, 'reading'); told.push(Number(share.toFixed(3))); });
    const [a, b] = [at('a'), at('b')];
    for (const [part, far] of [[a, 0.5], [b, 1], [a, 0.2], [a, 1], [b, 0.1]]) { busy(110); await part(far); }
    assert.deepEqual(told, [0.367, 0.613, 0.613, 0.98, 0.98]);
});

test('the page gets a turn, but not more often than it needs one', async () => {
    let turns = 0;
    let events = 0;
    const timer = setInterval(() => { turns++; }, 1);
    const at = pace(new Map([['', 1]]), () => { events++; })('');
    for (let k = 0; k < 1000; k++) await at(k / 1000);
    assert.equal(events, 0);
    for (let k = 0; k < 3; k++) { busy(110); await at(1); }
    clearInterval(timer);
    assert.equal(events, 3);
    assert.ok(turns >= 2);
});

test('an opening called off stops at its next turn', async () => {
    const control = new AbortController();
    const at = pace(new Map([['', 1]]), () => control.abort(), control.signal)('');
    busy(110);
    await assert.rejects(at(0.5), { name: 'AbortError' });
});

test('what is done elsewhere moves on while it lasts, and is all there at the end', async () => {
    const told = [];
    const far = meanwhile(100, 1, async (part) => { told.push(part); });
    const [first, second] = [far.start(60), far.start(40)];
    await wait(450);
    assert.ok(told.length >= 2 && told[0] > 0 && told.at(-1) > told[0] && told.at(-1) < 1);
    await first();
    await second();
    far.stop();
    assert.equal(told.at(-1), 1);
});

test('a generator gives the same in turns as at once', async () => {
    function* work() { yield 0.5; yield 1; return 'made'; }
    const told = [];
    assert.equal(atOnce(work()), 'made');
    assert.equal(await inTurns(work(), async (part) => { told.push(part); }), 'made');
    assert.deepEqual(told, [0.5, 1]);
});
