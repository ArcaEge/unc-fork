// Work done ahead of being asked for, once a page has drawn what it opened,
// and dropped when it opens something else.

const doing = new Set();

// Runs `work(signal)` when the page has had time to draw and is idle. The
// signal is aborted by quiet(), or with `opening`, the signal that the
// file was opened with.
export function later(work, opening = null) {
    if (opening?.aborted) return;
    const control = new AbortController();
    const { signal } = control;
    opening?.addEventListener('abort', () => control.abort(), { once: true });
    doing.add(control);
    const run = () => {
        if (signal.aborted) return;
        (async () => work(signal))().catch(() => {}).finally(() => doing.delete(control));
    };
    setTimeout(() => {
        if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 3000 }); else run();
    }, 300);
}

export function quiet() {
    for (const control of doing) control.abort();
    doing.clear();
}

// How many bytes of a file it is right to unpack ahead, when each takes about
// twenty of memory once read: by the memory the browser says there is. One
// that doesn't say is taken for a computer, unless it has a touch screen. No tab
// has room for more than MOST at that rate, whatever the computer has.
const MOST = 128 << 20;
export function roomAhead() {
    const { deviceMemory: memory, maxTouchPoints: touches = 0 } = globalThis.navigator || {};
    if (memory === undefined) return touches > 1 ? 4 << 20 : MOST;
    return memory >= 8 ? MOST : memory >= 4 ? 24 << 20 : 0;
}
