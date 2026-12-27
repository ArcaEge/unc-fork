// A program's own file that unc's reader for it can't draw, read with cadmpeg
// instead: it knows some versions that unc doesn't, and what cadmpeg writes
// itself lacks what those programs save to draw it by.

// What `own()` gives or, where it can't or that has no bodies to draw, cadmpeg's
// design of the file, if that has any. `read` is the opening's, and `format`
// cadmpeg's name for it.
export async function orWithCadmpeg(own, { read, signal }, { buffer, name, format, label }) {
    const drawn = (design) => Boolean(design?.components?.some((component) => component.bodies.length));
    let design = null;
    let why = null;
    try {
        design = await own();
        // (Null components are of a file that holds nothing to draw them by.)
        if (design.components) return design;
    } catch (error) {
        why = error;
    }
    signal?.throwIfAborted();
    const other = await read('cadmpeg', { buffer, name, formats: format, label }).catch(() => null);
    signal?.throwIfAborted();
    if (drawn(other)) {
        design?.dispose?.();
        return other;
    }
    other?.dispose?.();
    // (Why unc's own can't says more of its own program.)
    if (why) throw why;
    return design;
}
