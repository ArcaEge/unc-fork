// Errors a person can act on. Every reader throws an Error whose message
// finishes the sentence "Couldn't preview this file: …".

const TRIPPED = /zstd|incorrect header|invalid (block|distance|code)/i;

// A reader tripping over the file's own data (not a message it chose, but an
// error of JavaScript's or, as a RuntimeError, of WebAssembly's) means
// the file is damaged or of a kind it doesn't know; the reader's own words go
// to the console for whoever debugs it, and stay on the new error's `cause`.
export function readable(error) {
    const message = error?.message || '';
    const tripped = error instanceof TypeError || error instanceof RangeError || error?.name === 'TypeError' || error?.name === 'RuntimeError' || TRIPPED.test(message);
    // A lost connection is a TypeError too, and says so plainly.
    if (!tripped || /fetch|network|load failed/i.test(message)) return error;
    console.error(error);
    return new Error("it may be damaged, or saved in a way this preview can't read", { cause: error });
}
