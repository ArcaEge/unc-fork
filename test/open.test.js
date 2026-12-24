// unc.open: sources, archives, plugins, progress and calling it off.

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { download } from '../src/core/download.js';
import { createUnc } from '../src/index.js';
import { mtl, objBox, stlBox, zipOf } from './files.js';

const MM = [10, 20, 30];
const unc = createUnc();

test('an address is downloaded, with progress', async (t) => {
    const bytes = stlBox(MM);
    const server = createServer((request, response) => {
        if (request.url.startsWith('/gone')) { response.writeHead(404).end(); return; }
        response.writeHead(200, { 'Content-Length': bytes.length }).end(bytes);
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const events = [];
    const design = await unc.open(`${base}/files/my%20box.stl?v=2`, { onProgress: (event) => events.push(event) });
    assert.equal(design.name, 'my box');
    assert.deepEqual(events[0], { stage: 'downloading', received: 0, total: bytes.length });
    assert.deepEqual(events.at(-1), { stage: 'reading' });
    assert.equal(await unc.sizeOf(`${base}/a.stl`), bytes.length);
    await assert.rejects(unc.open(`${base}/gone.stl`), { message: "the file couldn't be fetched (404)" });
});

test('a download is whole whatever size the server says it is', async () => {
    const bytes = Uint8Array.from({ length: 5000 }, (_, k) => k);
    for (const said of [0, 5000, 3000, 1500, 9000, 1e15]) {
        const body = () => new ReadableStream({ start(c) { for (let at = 0; at < 5000; at += 1000) c.enqueue(bytes.slice(at, at + 1000)); c.close(); } });
        const got = await download('http://a/b', () => {}, { fetch: async () => new Response(body(), { headers: said ? { 'Content-Length': String(said) } : {} }) });
        assert.deepEqual(new Uint8Array(got), bytes, `${said}`);
    }
});

test('a file on this computer opens like an address', async (t) => {
    const picked = await unc.open(new File([stlBox(MM)], 'picked box.stl'));
    assert.equal(picked.name, 'picked box');
    assert.equal((await unc.open(new File([zipOf({ 'a.stl': stlBox(MM) })], 'a.zip'))).entries.length, 1);

    const parts = [new File([objBox(MM, 'paint.mtl')], 'box.obj'), new File([mtl()], 'paint.mtl')];
    const sibling = async (name) => parts.find((file) => file.name === name)?.arrayBuffer() ?? null;
    assert.deepEqual((await unc.open(parts[0], { sibling })).components[0].bodies[0].color, [1, 0, 0]);

    const folder = await mkdtemp(join(tmpdir(), 'unc-'));
    t.after(() => rm(folder, { recursive: true }));
    const path = join(folder, 'on disk.stl');
    await writeFile(path, stlBox(MM));
    assert.equal((await unc.open(pathToFileURL(path))).name, 'on disk');
    assert.equal((await unc.open(pathToFileURL(path).href)).name, 'on disk');
    await assert.rejects(unc.open(pathToFileURL(join(folder, 'gone.stl'))), { message: "the file isn't there" });
});

test('an archive lists its files, suggests one and finds the ones beside it', async () => {
    const archive = zipOf({ 'job/box.obj': objBox(MM, 'paint.mtl'), 'job/Paint.mtl': mtl(), 'notes.txt': new Uint8Array(3), '__MACOSX/._box.obj': new Uint8Array(3) });
    const found = await unc.open(archive, { name: 'job.zip' });
    assert.equal(found.kind, 'collection');
    assert.deepEqual(found.entries.map((entry) => [entry.path, entry.format?.id ?? null]), [['job/box.obj', 'obj'], ['job/Paint.mtl', null], ['notes.txt', null]]);
    assert.equal(found.suggested.path, 'job/box.obj');
    const design = await found.suggested.open();
    assert.deepEqual(design.components[0].bodies[0].color, [1, 0, 0]);
});

test('an archive inside an archive opens like a folder', async () => {
    const found = await unc.open(zipOf({ 'all.zip': zipOf({ 'a.stl': stlBox(MM) }), 'b.stl': stlBox(MM) }), { name: 'x.zip' });
    assert.deepEqual(found.entries.map((entry) => entry.path), ['all.zip/a.stl', 'b.stl']);
    assert.equal(found.suggested, null);
});

test('a plugin adds an extension, a kind of source, or replaces a reader', async () => {
    const box = async (name) => ({ ...(await unc.open(stlBox(MM), { name: 'box.stl' })), name });
    const cloud = { id: 'cloud', open: async ({ source }) => box(source.document) };
    const own = { id: 'own', extensions: { '.own': { label: 'Own', tier: 'native' }, '.stl': { label: 'Mine', tier: 'mesh' } }, open: async ({ name }) => box(`own ${name}`) };
    const extended = createUnc({ plugins: [cloud, own] });
    assert.equal((await extended.open({ kind: 'cloud', document: 'd1' })).name, 'd1');
    assert.equal((await extended.open(new Uint8Array(1), { name: 'x.own' })).name, 'own x.own');
    assert.equal(extended.formatOf('x.STL').label, 'Mine');
    assert.equal(unc.formatOf('x.stl').label, 'STL');
    const found = await extended.open(zipOf({ 'a.own': new Uint8Array(1), 'b.step': new Uint8Array(1) }), { name: 'x.zip' });
    assert.equal(found.suggested.path, 'a.own');
});

test('a plugin can give a document with parts of its own', async () => {
    const tabs = { id: 'tabs', open: async ({ source }) => {
        if (source.tab) return { ...(await unc.open(stlBox(MM), { name: 'a.stl' })), name: source.tab };
        const entries = ['one', 'two'].map((tab) => ({ path: tab, size: 0, encrypted: false, source: { kind: 'tabs', tab } }));
        return { kind: 'collection', entries, suggested: entries[1], link: 'there' };
    } };
    const found = await createUnc({ plugins: [tabs] }).open({ kind: 'tabs' });
    assert.equal(found.link, 'there');
    assert.equal(found.suggested, found.entries[1]);
    assert.equal((await found.suggested.open()).name, 'two');
});

test('a plugin can load its timeline later', async () => {
    const slow = { id: 'slow', open: async () => ({ ...(await unc.open(stlBox(MM), { name: 'a.stl' })), timeline: null, loadTimeline: async () => [{ name: 'Fillet1', parameters: [] }] }) };
    const design = await createUnc({ plugins: [slow] }).open({ kind: 'slow' });
    assert.equal(design.timeline, null);
    const [step] = await design.loadTimeline();
    assert.equal(step.kind, 'fillet');
    assert.equal(step.title, 'Fillet');
});

test('an opening can be called off', async () => {
    const stop = new AbortController();
    stop.abort();
    await assert.rejects(unc.open(stlBox(MM), { name: 'a.stl', signal: stop.signal }), { name: 'AbortError' });
});

test('a file nothing reads says so', async () => {
    await assert.rejects(unc.open(new Uint8Array(4), { name: 'a.docx' }), { message: "it isn't a kind of file this preview can read" });
});
