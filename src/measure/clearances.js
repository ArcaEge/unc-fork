// The gaps between many parts at once, such as a whole assembly's.

import { turn } from '../core/pace.js';
import { helpers, workerClient } from '../core/worker-client.js';
import { boxOf } from './clearance.js';
import { keeper } from './clearance-keeper.js';

// How finely what is close is cut up, for so many pairs: a big assembly's would
// fill the memory otherwise.
const DETAIL = [[60, 0.4], [300, 0.2], [1500, 0.1], [Infinity, 0.05]];
// The same where they are cut along steps, which needs fewer pieces to be as right.
const CUT = [[60, 0.2], [300, 0.1], [1500, 0.05], [Infinity, 0.03]];
// The most workers: each has its own copy of the parts it is at.
const CREW = 6;
// How long the page is held up at a time where there are no workers, and how
// long the workers are kept with nothing to do, in milliseconds.
const BUSY = 30;
const IDLE = 20_000;

const start = () => new Worker(new URL('./clearance-worker.js', import.meta.url), { type: 'module' });
let crew = [];
let idle = null;
let runs = 0;

// One in place, which gives the page a turn now and then.
function here() {
    const { measure, drop } = keeper();
    let since = Date.now();
    return {
        drop,
        async measure(asked) {
            if (Date.now() - since > BUSY) { await turn(); since = Date.now(); }
            return measure(asked);
        },
    };
}
function crewOf(count) {
    if (typeof Worker === 'undefined') return [here()];
    while (crew.length < Math.min(count, Math.max(1, helpers(CREW)))) {
        const client = workerClient(start);
        crew.push({
            drop: (keys) => client.tell({ kind: 'drop', keys }),
            measure: async (asked) => (await client.ask(asked)).found,
            stop: () => client.stop(),
        });
    }
    return crew;
}

// The pairs that may come within `reach` of each other, by the boxes around
// them. They go from left to right, so that few parts are held at a time.
function pairsOf(boxes, reach, only) {
    const order = boxes.map((_, k) => k).filter((k) => boxes[k].min[0] <= boxes[k].max[0]).sort((a, b) => boxes[a].min[0] - boxes[b].min[0]);
    const near = (one, two) => [1, 2].every((a) => boxes[one].min[a] - reach <= boxes[two].max[a] && boxes[two].min[a] - reach <= boxes[one].max[a]);
    const pairs = [];
    let open = [];
    for (const k of order) {
        open = open.filter((one) => boxes[one].max[0] + reach >= boxes[k].min[0]);
        for (const other of open) {
            const [one, two] = [Math.min(k, other), Math.max(k, other)];
            if (near(one, two) && only(one, two)) pairs.push([one, two]);
        }
        open.push(k);
    }
    return pairs;
}

// The gaps between any two of `parts` that come within `reach` of each other or
// overlap, each a list of bodies as for `clearance`. Measured in workers where
// there are any, and given as they are found: { done, one, two, found }, with
// how far it is from 0 to 1, the places of the two in the list, and what
// `clearance` gives of them, or null where they are further apart. `only(one,
// two)` says which pairs are wanted. `within` and `steps` are as for
// `clearance`, and `detail` is how finely `close` is cut up, 1 being as there.
export async function* clearances(parts, { within = 0.03, reach = within, steps = [], detail = null, only = () => true } = {}) {
    const boxes = parts.map(boxOf);
    const pairs = pairsOf(boxes, reach, only);
    if (!pairs.length) return;
    const options = { within, steps, reach, detail: detail ?? (steps.length ? CUT : DETAIL).find(([most]) => pairs.length <= most)[1] };
    const left = new Map();
    for (const k of pairs.flat()) left.set(k, (left.get(k) || 0) + 1);
    clearTimeout(idle);
    const run = ++runs;
    const keyOf = (k) => `${run}/${k}`;
    // Those with nothing to do, what each of them holds, and what they are at.
    const free = crewOf(pairs.length).slice(0, pairs.length).map((worker) => ({ worker, held: new Set() }));
    const all = [...free];
    const alone = here();
    const going = new Set();
    let next = 0;
    let done = 0;
    const send = (one) => {
        const [a, b] = pairs[next++];
        const take = [a, b].filter((k) => !one.held.has(k)).map((k) => { one.held.add(k); return [keyOf(k), parts[k]]; });
        const asked = { take, one: keyOf(a), two: keyOf(b), boxes: [boxes[a], boxes[b]], options };
        // A worker that can't be had, or that stops, is done without.
        const work = one.worker.measure(asked).catch(() => alone.measure({ ...asked, take: [a, b].map((k) => [keyOf(k), parts[k]]) }).finally(() => alone.drop([a, b].map(keyOf))))
            .then((found) => ({ work, by: one, one: a, two: b, found }));
        // (One that fails when nobody waits for it any more.)
        work.catch(() => {});
        going.add(work);
    };
    try {
        while (done < pairs.length) {
            while (free.length && next < pairs.length) send(free.pop());
            const { work, by, one, two, found } = await Promise.race(going);
            going.delete(work);
            free.push(by);
            for (const k of [one, two]) {
                left.set(k, left.get(k) - 1);
                if (left.get(k)) continue;
                for (const { worker, held } of all) if (held.delete(k)) worker.drop([keyOf(k)]);
            }
            yield { done: ++done / pairs.length, one, two, found };
        }
    } finally {
        for (const { worker, held } of all) worker.drop([...held].map(keyOf));
        if (run === runs) {
            idle = setTimeout(() => { for (const worker of crew.splice(0)) worker.stop(); }, IDLE);
            idle.unref?.();
        }
    }
}
