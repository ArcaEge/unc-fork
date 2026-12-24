// What is done ahead of being asked for, and when it isn't.

import assert from 'node:assert/strict';
import test from 'node:test';
import { later, quiet, roomAhead } from '../src/core/background.js';
import { workerClient } from '../src/core/worker-client.js';

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

test('work ahead waits, and is dropped for something else', async () => {
    const seen = [];
    later(() => { seen.push('dropped'); });
    quiet();
    later((signal) => { seen.push('begun'); signal.addEventListener('abort', () => seen.push('stopped')); return wait(1000); });
    assert.deepEqual(seen, []);
    await wait(400);
    assert.deepEqual(seen, ['begun']);
    quiet();
    assert.deepEqual(seen, ['begun', 'stopped']);
});

test('work ahead goes with the opening it is for', async () => {
    const seen = [];
    const opening = new AbortController();
    later(() => { seen.push('called off'); }, opening.signal);
    later(() => { throw new Error('nobody hears of this'); });
    opening.abort();
    later(() => { seen.push('called off before'); }, opening.signal);
    await wait(400);
    assert.deepEqual(seen, []);
});

test('room for it is judged by what the browser says', (t) => {
    const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    t.after(() => { if (was) Object.defineProperty(globalThis, 'navigator', was); else delete globalThis.navigator; });
    const room = (value) => { Object.defineProperty(globalThis, 'navigator', { value, configurable: true }); return roomAhead(); };
    assert.equal(room({ deviceMemory: 2, maxTouchPoints: 0 }), 0);
    assert.equal(room({ deviceMemory: 4 }), 24 << 20);
    assert.equal(room({ deviceMemory: 8, maxTouchPoints: 10 }), 128 << 20);
    assert.equal(room({ maxTouchPoints: 5 }), 4 << 20);
    assert.equal(room({ maxTouchPoints: 0 }), 128 << 20);
});

test('a stopped worker fails what waits for it, and another starts', async () => {
    const made = [];
    const others = [];
    const client = workerClient(() => {
        const worker = { gone: false, sent: [], postMessage(message) { this.sent.push(message); }, terminate() { this.gone = true; } };
        made.push(worker);
        return worker;
    }, (message) => others.push(message));
    const waiting = client.ask({ kind: 'load' });
    client.stop();
    await assert.rejects(waiting, (error) => error.stopped === true);
    assert.ok(made[0].gone);
    const next = client.ask({ kind: 'load' });
    made[1].onmessage({ data: { helpers: true } });
    made[1].onmessage({ data: { id: made[1].sent[0].id, states: [1] } });
    assert.deepEqual((await next).states, [1]);
    assert.deepEqual(others, [{ helpers: true }]);
});
