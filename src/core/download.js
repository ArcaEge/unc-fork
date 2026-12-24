// Fetches a file, saying how much has come as it comes: progress({ stage:
// 'downloading', received, total }), total 0 where the server doesn't say.
export async function download(url, progress = () => {}, { signal, fetch = globalThis.fetch } = {}) {
    const response = await fetch(url, { credentials: 'same-origin', signal });
    if (!response.ok) throw new Error(`the file couldn't be fetched (${response.status})`);
    const total = Number(response.headers.get('Content-Length')) || 0;
    if (!response.body) return response.arrayBuffer();
    const reader = response.body.getReader();
    // Put straight where it goes, as far as the size the server says is right:
    // a big file in pieces and then whole would be in memory twice.
    let whole = null;
    try { whole = total ? new Uint8Array(total) : null; } catch { /* no server's word is worth failing for */ }
    const chunks = [];
    let received = 0;
    // The size shows as soon as it is known, then how much has come.
    progress({ stage: 'downloading', received, total });
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (whole && !chunks.length && received + value.length <= total) whole.set(value, received); else chunks.push(value);
        received += value.length;
        progress({ stage: 'downloading', received, total });
    }
    if (whole && !chunks.length) return received === total ? whole.buffer : whole.buffer.slice(0, received);
    const bytes = new Uint8Array(received);
    let at = received - chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (at) bytes.set(whole.subarray(0, at));
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
    return bytes.buffer;
}

// A file on this computer, by its file: address. Node only: a page gets a
// local file as a File, from a picker or a drop.
export async function readLocal(url) {
    const fs = 'node:fs/promises';
    const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
    const bytes = await readFile(new URL(url)).catch((error) => {
        throw new Error(error.code === 'ENOENT' ? "the file isn't there" : `the file couldn't be opened (${error.code || error.message})`);
    });
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

// How big a file is, without fetching it, or 0 where the server doesn't say.
export async function sizeOf(url, { fetch = globalThis.fetch } = {}) {
    try {
        const response = await fetch(url, { method: 'HEAD', credentials: 'same-origin' });
        return Number(response.headers.get('Content-Length')) || 0;
    } catch {
        return 0;
    }
}
