// The workers that read a design's histories (history-worker.js), from the
// page's side. A design has one crew for all its components and the designs
// it links to, started when its history is first needed.

import { room } from '../../core/kept.js';
import { newestOnly, workerClient } from '../../core/worker-client.js';
import { unzipEntry } from '../../core/zip.js';
import { ready } from '../../kernels/module.js';
import { readBrepBodies, readBrepHistory, readBrepShape } from './brep.js';

const start = () => new Worker(new URL('./history-worker.js', import.meta.url), { type: 'module' });

// How many workers help with a state's faces at most: a core is left for the
// page and one for the worker they help. A device short of memory has none.
function most() {
    const { hardwareConcurrency: cores = 2, deviceMemory: memory = 8 } = globalThis.navigator || {};
    return memory < 4 ? 0 : Math.max(0, Math.min(HELPERS, cores - 2));
}
const HELPERS = 3;
const AT_ONCE = 4;

export function historyCrew() {
    let helpers = [];
    const kept = room();
    const dismiss = () => { helpers.forEach((helper) => helper.terminate()); helpers = []; };
    const client = workerClient(start, (message) => {
        if (message.failed) dismiss();
        if (!message.helpers) return;
        try {
            for (let k = most(); k > 0; k--) {
                const helper = start();
                const { port1, port2 } = new MessageChannel();
                helper.onerror = (event) => { event.preventDefault?.(); client.tell({ kind: 'lost' }); };
                helper.postMessage({ kind: 'help', port: port1 }, [port1]);
                client.tell({ kind: 'helper', port: port2 }, [port2]);
                helpers.push(helper);
            }
        } catch {
            // It meshes them all itself.
        }
    });

    // Steps are near each other by their place among the states. (Without a
    // history there are none to go back to, and nothing is kept: an assembly's
    // files would come to gigabytes.)
    const shelfOf = (states) => {
        if (states.every((number) => number === null)) return { has: () => false, set() {} };
        const places = new Map(states.map((number, k) => [number, k]));
        return kept.shelf((number) => places.get(number) ?? 0);
    };

    // The files being read. An assembly can have hundreds, more than the worker
    // keeps open, so each is asked about before many others are sent.
    const loading = new Set();
    async function ask(entry) {
        while (loading.size >= AT_ONCE) await Promise.race(loading);
        const { method, size } = entry;
        const key = client.key();
        const load = async (message) => {
            const raw = message.raw.slice().buffer;
            return client.ask({ kind: 'load', key, ...message, raw }, [raw]);
        };
        const send = async () => {
            const answer = method === 0 || method === 93 ? await load({ method, size, raw: entry.raw }) : { packed: true };
            return answer.packed ? load({ method: 0, raw: await unzipEntry(entry) }) : answer;
        };
        const first = send();
        const done = first.catch(() => {}).then(() => loading.delete(done));
        loading.add(done);
        const answer = await first;
        // The worker keeps only so many open, and is sent it again after that.
        let sending = null;
        const about = async (message) => {
            for (let tries = 0; ; tries++) {
                try {
                    return await client.ask({ key, ...message });
                } catch (error) {
                    if (!error.gone || tries > 2) throw error;
                    await (sending ||= send().finally(() => { sending = null; }));
                }
            }
        };
        return {
            states: answer.states,
            // One state is worked on at a time; asked for others meanwhile
            // (the timeline being dragged), only the newest waits its turn.
            state: newestOnly(async (number) => {
                const { bodies, memory } = await about({ kind: 'state', number });
                kept.worker('reader', memory);
                return bodies;
            }, shelfOf(answer.states)),
            ahead: (numbers) => client.tell({ kind: 'ahead', key, numbers }),
            shape: async (number, k) => (await about({ kind: 'shape', number, k })).shape,
        };
    }

    async function read(entry) {
        if (client.available) {
            try {
                return await ask(entry);
            } catch (error) {
                if (error.stopped) throw error;
                // A browser that can't start one reads it here.
            }
        }
        const bytes = await unzipEntry(entry);
        await ready();
        const at = readBrepHistory(bytes, { keep: false });
        if (at) return { states: at.states, state: newestOnly(async (number) => at(number), shelfOf(at.states)), ahead() {}, shape: async (number, k) => at.shape(number, k) };
        return { states: [null], state: newestOnly(async () => readBrepBodies(bytes), shelfOf([null])), ahead() {}, shape: async (number, k) => readBrepShape(bytes, k) };
    }
    // Copies of a component have one history between them, and so have those of
    // a linked design that was read again: it is by where in the file it is.
    let opened = new WeakMap();

    return {
        // Whether work can be done ahead without holding the page up.
        apart: client.available,
        // The history in an archive's entry: its states, and a function giving
        // one state's bodies, as a promise, and another giving one body's exact
        // shape (sabShape's numbers). Without a history there is one
        // state, null: the bodies as they are.
        open(entry) {
            const { buffer, byteOffset } = entry.raw;
            if (!opened.has(buffer)) opened.set(buffer, new Map());
            const here = opened.get(buffer);
            if (!here.has(byteOffset)) {
                const reading = read(entry);
                here.set(byteOffset, reading);
                reading.catch(() => here.delete(byteOffset));
            }
            return here.get(byteOffset);
        },
        // Nothing more is to be meshed ahead.
        quiet: () => client.tell({ kind: 'quiet' }),
        stop() { dismiss(); client.stop(); kept.clear(); opened = new WeakMap(); },
    };
}
