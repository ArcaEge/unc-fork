// Asking a worker things and waiting for its answers. The worker is started
// with the first ask and kept. `start` makes it, so that the format can name
// its own script where bundlers see it: new Worker(new URL('./x.js',
// import.meta.url), { type: 'module' }). `other` takes the messages that
// answer nothing.
export function workerClient(start, other = () => {}) {
    let worker = null;
    let asks = 0;
    let keys = 0;
    const waiting = new Map();
    const running = () => {
        if (worker) return worker;
        worker = start();
        worker.onmessage = ({ data }) => {
            const ask = waiting.get(data.id);
            waiting.delete(data.id);
            if (!ask) { other(data); return; }
            if (data.error) ask.reject(Object.assign(new Error(data.error), { gone: data.gone })); else ask.resolve(data);
        };
        worker.onerror = (event) => {
            event.preventDefault?.();
            other({ failed: true });
            for (const ask of waiting.values()) ask.reject(new Error('the history reader stopped'));
            waiting.clear();
            worker = null;
        };
        return worker;
    };
    return {
        get available() { return typeof Worker !== 'undefined'; },
        // A name for something the worker keeps between asks.
        key: () => `h${++keys}`,
        async ask(message, transfer = []) {
            const to = running();
            return new Promise((resolve, reject) => {
                const id = ++asks;
                waiting.set(id, { resolve, reject });
                to.postMessage({ ...message, id }, transfer);
            });
        },
        // A message with no answer.
        tell(message, transfer = []) { worker?.postMessage(message, transfer); },
        // Ends the worker, and all that waits for it with `stopped` on the
        // error. The next ask starts another.
        stop() {
            worker?.terminate();
            worker = null;
            const all = [...waiting.values()];
            waiting.clear();
            for (const ask of all) ask.reject(Object.assign(new Error('the history reader was stopped'), { stopped: true }));
        },
    };
}

// How many workers are worth having beside the one a file is read in. One core
// is left for the page, and a phone's few are slow and short of memory. `most` is
// for work that gains from more of them.
export function helpers(most = 3) {
    const { hardwareConcurrency: cores = 2, deviceMemory: memory = 8, maxTouchPoints: touches = 0 } = globalThis.navigator || {};
    if (memory < 4) return 0;
    return Math.max(0, Math.min(cores - 2, touches > 1 ? 1 : most));
}

// `work(key)`, one key at a time, each answer kept in `done`. Asked for others
// meanwhile, only the newest waits its turn; the rest are superseded. Asked
// again for one that is being worked on or waiting, both get its answer.
export function newestOnly(work, done = new Map()) {
    let busy = null;
    let next = null;
    const run = (one) => {
        busy = one;
        work(one.key).then(
            (answer) => { done.set(one.key, answer); one.resolve(answer); },
            (error) => one.reject(error),
        ).finally(() => {
            busy = null;
            if (!next) return;
            const waiting = next;
            next = null;
            if (done.has(waiting.key)) waiting.resolve(done.get(waiting.key)); else run(waiting);
        });
    };
    return (key) => {
        if (done.has(key)) return Promise.resolve(done.get(key));
        for (const one of [busy, next]) if (one?.key === key) return one.answer;
        const one = { key };
        one.answer = new Promise((resolve, reject) => Object.assign(one, { resolve, reject }));
        if (busy) {
            next?.reject(new Error('superseded'));
            next = one;
        } else run(one);
        return one.answer;
    };
}
