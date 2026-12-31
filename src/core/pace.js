// How far an opening is, for formats that read a file on the page's own thread.
// A page can't draw while it is kept busy, so telling it how far things are is
// only worth something with a pause for it to show that.

// How long the page is kept busy before it gets a turn, in milliseconds. A turn
// costs up to a frame, so this many keep that to little of the whole.
const TURN = 100;
// Where something takes far longer than its size says, how far it is hardly
// changes. After the first of these it moves on by itself, by this share of what
// is left in the second. In milliseconds.
const STUCK = 2000;
const CREEP = 100_000;
// Kept for what comes after all that is counted.
const MOST = 0.98;

// Resolves once the page has drawn, or could have: one in the background is
// never asked to.
export const turn = () => new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function') { setTimeout(resolve); return; }
    const late = setTimeout(resolve, 50);
    requestAnimationFrame(() => { clearTimeout(late); setTimeout(resolve); });
});

// `sizes` has how much work each part of the file is, by name, in any unit.
// Gives a function: at(name) is what the reader of that part calls as it goes,
// and awaits, with how far through the part it is, from 0 to 1.
export function pace(sizes, progress, signal = null) {
    const total = Math.max(1, [...sizes.values()].reduce((sum, size) => sum + size, 0));
    const far = new Map();
    let done = 0;
    let since = Date.now();
    let shown = 0;
    // When it last came on by itself, and how far it was.
    let moved = { when: since, share: 0 };
    return (name) => async (part) => {
        const before = far.get(name) || 0;
        const now = Math.min(1, Math.max(before, part));
        far.set(name, now);
        done += (now - before) * (sizes.get(name) || 0);
        if (Date.now() - since < TURN) return;
        const share = Math.min(MOST, (done / total) * MOST);
        const time = Date.now();
        if (share > moved.share + 0.01) moved = { when: time, share };
        else if (time - moved.when > STUCK) shown += ((MOST - shown) * (time - since)) / CREEP;
        shown = Math.max(shown, share);
        progress({ stage: 'reading', share: shown });
        await turn();
        since = Date.now();
        signal?.throwIfAborted();
    };
}

// How far some parts done elsewhere are, such as in workers, which can't say:
// told as they end, and moved on a little meanwhile by how long they take, so
// that it never stands still. `usual` is how long one takes, in milliseconds for
// each unit of its size. start(size) gives what ends that part; stop() ends all.
export function meanwhile(total, usual, at) {
    const going = new Set();
    let done = 0;
    const tell = () => {
        const now = Date.now();
        return at([...going].reduce((sum, { size, began }) => {
            const spent = now - began;
            return sum + (size * spent) / (spent + size * usual + 1);
        }, done) / Math.max(1, total));
    };
    const timer = setInterval(() => { if (going.size) tell().catch(() => {}); }, 200);
    timer.unref?.();
    return {
        start(size) {
            const one = { size, began: Date.now() };
            going.add(one);
            return () => {
                going.delete(one);
                done += size;
                return tell();
            };
        },
        stop() { clearInterval(timer); },
    };
}

// Does all of a generator's work with a turn wherever it stops, which it does
// with how far it is, and gives what it returns.
export async function inTurns(work, at) {
    for (;;) {
        const { done, value } = work.next();
        if (done) return value;
        await at(value);
    }
}

// The same all at once.
export function atOnce(work) {
    for (;;) {
        const { done, value } = work.next();
        if (done) return value;
    }
}
