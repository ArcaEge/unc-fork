// Bodies' exact shapes, for exporting them. What reads one stands beside the
// body rather than on it, since it is only wanted now and then.

const readers = new WeakMap();

// `read` gives the body's shape, as export/solids.js takes it, or null.
export function giveExact(body, read) {
    readers.set(body, read);
    return body;
}

// What reads a body's, or null: for another made from it.
export const exactOf = (body) => readers.get(body) || null;

// For every body of a design that has none of its own: read(body).
export const exactFrom = (design, read) => giveExact(design, read);

// The exact shape of a body of `design`, or null where only its mesh is known.
export async function exactShape(design, body) {
    try {
        const own = readers.get(body);
        return (own ? await own() : await readers.get(design)?.(body)) || null;
    } catch (error) {
        if (error.stopped) throw error;
        return null;
    }
}
