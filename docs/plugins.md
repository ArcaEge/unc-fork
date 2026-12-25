# Writing a plugin

A plugin teaches unc to read one more kind of thing. unc's own formats are plugins too: they are in `src/formats/`, one folder each, registered in the same way as yours.

```js
export const pts = {
    id: 'pts',
    extensions: { '.pts': { label: 'Points', tier: 'mesh' } },
    async open({ buffer, name, extension }, ctx) {
        return named(design([meshBody(trianglesIn(buffer), 'Scan')]), name);
    },
};

const unc = createUnc({ plugins: [pts] });
```

`open` gives back a [design](using-unc.md#a-design), `{ kind: 'collection', entries }` or `{ kind: 'picture', picture }`. A plugin that names an extension unc already reads takes it over.

## Tiers

A tier says what a file is next to others, which decides what a zip shows first: `assembly`, then a lone `native`, `exchange` or `mesh` file, then a lone `secondary` one (a drawing or toolpath that usually sits beside a model). `picture` is only a picture, `collection` holds other files.

## The context

| | |
| --- | --- |
| `ctx.progress(event)` | say what is going on (the events in [using-unc.md](using-unc.md#progress)) |
| `ctx.bodies` | takes some of the design's bodies before it is ready, as `ctx.bodies(bodies, { upAxis })`; `null` where the page doesn't want them |
| `ctx.signal` | aborted when the page has given up; pass it to `fetch` |
| `ctx.sibling(name)` | another file beside this one, as a buffer, or `null` |
| `ctx.read(id, { buffer })` | read a file inside this one with another format |
| `ctx.mesher()` | start OpenCascade: `mesh(bytes, 'brep' \| 'step' \| 'iges', options)`, then `stop()` |
| `ctx.remember(bytes, what, make)` | what `make()` gives for these bytes, a mesher's answer, from the disk if the page [keeps them](using-unc.md#remembering-models) |
| `ctx.remembers` | whether `ctx.remember` keeps anything, for work worth doing only when it does |

Throw an `Error` whose message finishes "Couldn't preview this file: …" for anything a person should know. A `TypeError` or `RangeError` is taken as the file being damaged.

## Things that aren't files

A plugin that reads from a service needs no `extensions`. It is opened by its id, and gets the whole source:

```js
const cloud = {
    id: 'cloud',
    async open({ source }, { progress, signal }) {
        progress({ stage: 'reading' });
        const answer = await (await fetch(`/cloud/${source.document}`, { signal })).json();
        return { ...design(bodiesOf(answer)), timeline: null, loadTimeline: () => stepsOf(source.document) };
    },
};
await unc.open({ kind: 'cloud', document: 'abc' });
```

A slow timeline can wait for `loadTimeline()`, as here. A document with several parts can be a collection whose entries have a `source` in place of `bytes`:

```js
return { kind: 'collection', entries: tabs.map((tab) => ({ path: tab.name, size: 0, encrypted: false, source: { kind: 'cloud', document, tab: tab.id } })) };
```

Anything else on an entry or the collection is passed on as it is. Set `suggested` to one of the entries to say which comes first.

## The kit

`@arcaege/unc/kit` has the pieces unc's formats are built from.

- `design(bodies)`, `named(design, fileName)`: an empty design around some bodies
- `meshBody(triangles, name, colours)`: a body from bare triangles; finds its faces and edges
- `bodyFrom(meshes, matrix, { edges })`: a body from meshes that know their faces, as OpenCascade gives them
- `meshExactPart(part, finished)`: triangles from exact shapes (below)
- `listZip`, `unzipEntry`, `download`, `workerClient`, `newestOnly`, `ready`

Await `ready()` before using the meshing ones outside `open` (it has already been awaited inside).

### Exact shapes

`meshExactPart({ faces, edges })` works in **metres** and answers in centimetres.

- An edge is `{ start, end, mid, quarter, sweep, curve }`: points along it, and a `curve` of type `line`, `circle`, `ellipse` or `bspline`.
- A face is `{ id, surface, loops, spline, area, box, outside }`. `surface` has a type of `plane`, `cylinder`, `cone`, `sphere`, `torus` or `extruded`; `loops` are lists of `[edge index, forward]`, with the face on the left; `spline` is a B-spline surface in place of `surface`; `area` and `box` help where the edges leave a side open.
- `finished` is a mesh of the finished part with `faceIds`, reused for faces of a kind unc can't mesh.

`approximate` in the answer counts faces that had to be filled from their outline.

## Adding a format to unc itself

1. Make `src/formats/<name>/index.js` exporting the plugin, with the reading in files beside it.
2. Add it to the list in `src/index.js`.
3. Import only from `core/`, `kernels/`, `assembly/` and your own folder. `npm run check` fails if a format imports another; use `ctx.read`.
4. Add a test with a file made in `test/files.js`, and a section in [formats.md](formats.md).
