# Using unc

```js
import { createUnc, measure } from '@arcaege/unc';

const unc = createUnc();
const design = await unc.open(url, { onProgress, signal });
```

[types/index.d.ts](../types/index.d.ts) lists every field. This page explains the ones that matter.

## Opening

`unc.open(source, options)` takes an address, a `Blob` or `File`, a buffer, or `{ kind: 'plugin id', ... }` for a plugin that reads something other than files.

| Option | |
| --- | --- |
| `onProgress(event)` | what is going on, for a status line |
| `signal` | an `AbortSignal` that calls the opening off |
| `name` | the file's name, when the source doesn't give it (its ending picks the reader) |
| `format` | a format's id, when the name doesn't say |
| `sibling(name)` | gives the bytes of a file beside this one, or `null`: an assembly's parts, an OBJ's colours |

It answers with one of three things, told apart by `kind`:

- `'design'`: something to draw.
- `'collection'`: several things to choose from, such as a zip's files. Each entry has `path`, `size`, `encrypted`, `format` (`null` when unc can't read it), `bytes()` and `open(options)`. `suggested` is the one worth showing first, or `null`.
- `'picture'`: only a picture (a SolidWorks drawing), as a `Blob`.

### Files on this computer

A `File` works as an address does, whether it comes from a picker or a drop, and nothing is uploaded:

```js
input.addEventListener('change', async () => {
    const [file] = input.files;
    const design = await unc.open(file);
});
canvas.addEventListener('dragover', (event) => event.preventDefault());
canvas.addEventListener('drop', async (event) => {
    event.preventDefault();
    const design = await unc.open(event.dataTransfer.files[0]);
});
```

When someone picks several files, such as an assembly and its parts, let unc find the others by name:

```js
const files = [...input.files];
const sibling = async (name) => {
    const found = files.find((file) => file.name.toLowerCase() === name.toLowerCase());
    return found ? found.arrayBuffer() : null;
};
await unc.open(files[0], { sibling });
```

In Node, use a `file:` address, or read the file yourself and give its name:

```js
await unc.open(pathToFileURL('bracket.step'));
await unc.open(await readFile('bracket.step'), { name: 'bracket.step' });
```

### Progress

`stage` is `downloading` (with `received` and `total`), `unpacking`, `reading`, `placing` (with `name`) or `meshing` (with `name`, `done` and `total`). A `reading` or `meshing` event may also have `share`: how far the whole opening is, from 0 to 1, for a loading bar. It never goes back, and comes several times a second while a Fusion design is read or a STEP, IGES, BREP or Parasolid file is meshed. A Fusion design is read on the page's own thread, so unc also pauses for a frame about ten times a second, for the page to draw it. unc gives facts and leaves the wording to you.

### Bodies ahead of the rest

A big STEP or CATIA file can take a minute. `onBodies(bodies, { upAxis })` is given some of its bodies each time a few are ready, where they belong, so a page can draw them meanwhile. The design that follows has these same bodies, among the rest. Of a big CATIA part, it is given the rougher mesh that the file has of itself, once, and the design has the exact shape in its place. `upAxis` is a guess from what there is so far. Other files, and small or remembered ones, come all at once without it.

### Errors

A failed opening rejects with an `Error` whose message finishes a sentence like "Couldn't preview this file: …". When a file trips a reader up, the reader's own error is on `cause` and in the console.

## Setting up

```js
createUnc({ plugins: [], occtBase: 'https://example.com/occt/', mesher })
```

FreeCAD, STEP, IGES and BREP files need OpenCascade (about 7.6 MB). It is fetched when the first one is opened, from jsDelivr unless `occtBase` names a folder with `occt-import-js.js` and `occt-import-js.wasm` in it. A document with several big shapes is meshed by up to three workers, which share one download. A STEP file larger than about 1.5 MB is divided, and its parts meshed by as many workers as the device has cores for, less one for the page, and eight at most: three where the browser says there is less than 8 GB of memory, one with less than 4 GB, and two on a phone or tablet that doesn't say.

In Node there is no such worker, so pass a `mesher`: [test/occt.js](../test/occt.js) is one. With `workers`, how many parts of a file it meshes at once, big STEP files are divided for it too. That is quicker even with one, since OpenCascade is slow with files of many parts.

### Remembering models

```js
createUnc({ remember: true })          // or { limit: 200 * 2 ** 20, slow: 0 }
```

What took more than a second or two to mesh is then kept on the device's disk, in IndexedDB, so the same STEP, IGES, BREP, Parasolid or FreeCAD shapes, or the exact shapes of a Fusion design (its hidden bodies, and those of a design with no display meshes), open again without meshing. `slow`, in milliseconds, is how long meshing has to take to be kept: 0 keeps everything, for a page that opens a file ahead of time so that it opens at once later. It is looked for by the file's contents and unc's version, so neither a changed file nor a newer unc gets an old model, and it comes back exactly as it was. At most 500 MB is kept unless you give a `limit`: past that, what was used longest ago goes first, and one model may take up half. What an older version kept is deleted. Where the browser has no storage to give, as in a private window or on a page without HTTPS, files open as they would without this.

It is off unless you ask, since it leaves people's models on their computer, where others who use the same browser could find them.

### In a page with no bundler

unc is plain ES modules and works as it is, served from your own site (its workers have to be same-origin). It needs an import map:

```html
<script type="importmap">
{ "imports": {
    "@arcaege/unc": "/static/unc/index.js",
    "@arcaege/unc/kit": "/static/unc/kit.js",
    "fzstd": "https://cdn.jsdelivr.net/npm/fzstd@0.1.1/esm/index.mjs",
    "three": "https://cdn.jsdelivr.net/npm/three@0.164.1/build/three.module.js",
    "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.164.1/examples/jsm/"
} }
</script>
```

`/static/unc/` is the package's `src` folder. `three` is only for `.glb` files. `.wasm` files should be served as `application/wasm`.

## A design

Lengths are in **centimetres**, areas in cm², volumes in cm³, densities in g/cm³, angles in radians. Matrices are 16 numbers in column order, as three.js keeps them. Colours are RGB from 0 to 1.

- `components`: the first is the root. Each has `bodies`, `sketches`, `planes` (some formats) and `hidden` (names of bodies that have no shape here: saved hidden, or, in a STEP file, beyond OpenCascade). Positions are already applied, so everything draws where it is.
- A body's `triangles` are unindexed, nine numbers each, with `normals` to match. `faceStarts` is the first triangle of each face, `edges` the outlines as line segments and `edgeStarts` the first segment of each edge.
- `color` is one colour for the body; `colors`, where there is one, a colour for every corner. `opacity` is there for a body one can see through, such as glass.
- A sketch's `lines` are segments, with `lineStarts` as for edges.
- `timeline`: the steps, each with `name`, `kind` (`extrude`, `fillet`, …, for picking an icon), `title`, `settings` as label and value, and `parameters` with `label` and `expression`.
- `upAxis`: which way is up in its coordinates, `'z'`, `'y'` or another axis, with a minus when it is the other way (`'-z'`). A STEP file doesn't say, so there it is a guess, and worth letting people change.
- `unit` (the unit to show measurements in), `details` (who saved it and when, as label and value), `material`, `picture`.

Call `design.dispose()` when it has one and you are done with the design. It stops the workers kept for rolling back and frees their memory, which can be a gigabyte for a very big Fusion design.

### Hidden bodies

A design can hold bodies that were hidden when it was saved. Those that are quick to work out are already in their component's `bodies`, with `hidden` set, so start them switched off. A Fusion design that has `loadHidden` can have more:

```js
const found = await design.loadHidden({ ahead: true });
```

It adds them to their components' `bodies` and gives them as `[{ component, body }]`. Afterwards `component.hidden` has only the names of any that couldn't be drawn. It reads the design's exact shapes, which for a big design takes several seconds and a lot of memory. With `ahead` it gives `null` instead where that can't be done off the page or there isn't the memory to spare; leave it out when someone has asked to see them.

### Rolling back

`design.rollback(count)`, where a design has it, gives the design after its first `count` steps:

```js
const { bodies, replaces, note } = await design.rollback(4);
```

`bodies` are the ones to draw, each `{ component, body }`; `replaces(body)` says whether a finished body gives way to them. `bodies: null` means it looks as it does finished, and `note` says so when that is because the file skips the step. `design.rollbackLive` says it is quick enough to follow a slider. `newestOnly` helps when it isn't. It keeps every answer, unless you give it something with a Map's `has`, `get` and `set` to keep them in.

Steps shown before are kept so that they come back at once, and the ones furthest from where you are are let go of before the tab reaches about 3 GB.

### Exporting

```js
const { blob, extension, flat } = await design.export([{ name: 'Lid', bodies }], 'step');
```

Writes bodies to a file, in millimetres: `'step'`, `'iges'`, `'x_b'` (Parasolid), `'sldprt'` (SolidWorks), `'f3d'` (Fusion), `'fcstd'` (FreeCAD), `'3dm'` (Rhino), `'solidcraft'`, `'usdz'` (OpenUSD), `'3mf'` or `'stl'`. The first argument is a list of parts, each a component's name and the bodies of it to write: the finished ones, or those a rollback gave. It takes `name`, `onProgress({ done, total })` and `signal` as options.

All but the last two are written by [cadmpeg](https://github.com/cadmpeg/cadmpeg), of which the part for that format is fetched the first time (2 to 13 MB). They hold finished shapes, with no history or sketches.

A STEP file has each part as a product, in an assembly where there are several, with names and colours, and so do Parasolid, Rhino, SolidCraft and OpenUSD ones. The other formats have all the bodies in one part. Bodies of a Fusion, SolidWorks, FreeCAD or Parasolid file, and of those that cadmpeg reads, are written with their true surfaces and curves, at any step. The parts of a SolidWorks assembly need their own files beside it for that. Parts that are the same but for where they are are written once, for each name and colours they have, and are placed: a hundred screws take about as much as one. Where only a body's mesh is known, as for an STL, it is made of flat faces, one for each flat region: a box is six, but a cylinder is as many as it was drawn with. `flat` lists those bodies, so that you can say so. A body whose exact shape a format can't hold is written with flat faces too, and is in `refused` as well. `losses` lists what else the format can't hold, in cadmpeg's own words.

STL and 3MF are the meshes as drawn, with the hair gaps between faces closed. An STL is one mesh; a 3MF has an object for each body, with its name and colours.

### Drawing round faces

Round faces come as the file or OpenCascade has them, with 16 to 30 flat sides a turn. That is close enough for most things, but up close a hole isn't round, and a shaft in it seems to have less room than it has, or none. `rounded(body, { off, freeform, most })` gives the same mesh with more sides where a face curves:

```js
import { rounded } from '@arcaege/unc';

const mesh = rounded(body.copy?.of || body) || body;
```

Nothing in it is more than `off` centimetres off the true surface (0.001, which is 0.01 mm), unless that would take more than `most` triangles or fold a sliver beside it over. In a big design, `freeform: 0.003` lets faces that are no cylinder, cone, ball or ring be further off, which saves most of the triangles that turbine blades and the like would take. It has the same faces and edges in the same order, and the body isn't changed, so exports and measurements don't change with it. It is null for a body that is round enough, or that has no normals to go by. An STL, which has only flat faces, stays as it is. Most designs get two to three times as many triangles, at about a second for a million of them.

Pass its `faceSurfaces` along when measuring gaps on it: with so many small pieces, they can't be told from the corners any more.

### Moving an assembly

`design.mechanism()` gives an assembly's moving parts, or `null` when it has no joints. Components fastened together are one *cluster*.

```js
const mechanism = design.mechanism();
const cluster = mechanism.clusterOf(componentIndex);
const motion = mechanism.motion(cluster);     // what its joint allows
poses = mechanism.drag(poses, cluster.index, { local, point, turn: null });
```

A pose is a matrix from where a cluster was drawn to where it is now; they start as identities, one for each of `mechanism.clusters`. `drag` takes the point that was grabbed (`local`, in drawn coordinates) and where it should go, and gives new poses that keep every joint together. `solves(cluster)` is false when so many parts move that this would be too slow for a pointer.

A joint may have `limits`: `{ turn, slide }`, each `[min, max]` (radians, or centimetres along the joint's z axis) of how far `b` may move against `a` from where they are drawn, with `null` for no limit that way. `drag` stops where a limit is reached, and `motion(cluster).limits` gives them. A cluster moved some other way, when `solves` is false, is brought back within them by premultiplying it, and what moves with it, by `limit(poses, cluster.index)`, which is null when it is already within them.

### Measuring

`design.properties(bodies)` gives the volume, area, mass and size of some bodies together. `closed` is false when one has holes, so its volume means nothing, and `exact` is true when the numbers are the CAD program's own.

`measure` works on what a person picks:

- `describeCurve(segments)`: a line, circle, arc or curve, with its length and radius
- `describeFace(triangles)`: its area, middle, and normal if it is flat
- `between(one, two)`: the gap, where it is, the angle, and the distance between axes and planes
- `clearance(one, two, { within })`: the gaps between two parts, see below
- `clearances(parts, { within })`: the same for all parts of an assembly that are near each other
- `planeThrough(points)`, `massOf(triangles)`, `surfaceArea(triangles)`

`clearance` tells whether one part fits another. Each part is a list of bodies, `{ triangles, matrix, faceStarts, faceSurfaces }`, with `matrix` null for one that is where it was drawn. For a `copy`, pass what it is `of` and its matrix.

```js
const { gap, sides, close } = measure.clearance([peg], [plate], { within: 0.03 });
```

`gap` is the smallest there is, and less than 0 where the parts overlap. `sides` has every side where they face each other, the tightest first: a `flat` one with the `direction` it is on (as seen from the part that is in the other, or else the first), a `round` one for a shaft in its hole, with both `diameters`, and one `curved` one for all else. Each has its `smallest` and `largest` gap and where those are. `close` is for drawing: the triangles of each part that are nearer to the other than `within`, or inside it, with the gap at each corner. Where a curve touches in a point or along a line, the triangles it goes through have a gap of 0. Without `within` it is empty, which takes much less time.

With `steps`, the gaps where what is drawn of `close` changes, such as where a colour ends, it is cut along those, and only cut up as finely as that needs.

`clearances` measures any two of a list of parts that come within `reach` of each other (`within`, if not given) or overlap, in workers where there are any, and gives each as it is found:

```js
for await (const { done, one, two, found } of measure.clearances(parts, { within: 0.03 })) {
    if (found) console.log(names[one], names[two], found.gap);
}
```

`one` and `two` are places in `parts`, `found` is what `clearance` gives, or null for two that turned out to be further apart, and `done` goes to 1. `only(one, two)` says which pairs are wanted. `detail` is how finely `close` is cut up: 1 is as fine as `clearance`, and without it there is less the more pairs there are. Leaving the loop ends the work.

Cylinders, cones, balls, rings and flat faces are measured as what they are, from `faceSurfaces` or from the corners of their triangles. Other curves are measured as the triangles they are drawn with, and so are the curves of a file that only has flat pieces, such as an STL. A body with holes in its surface has no inside, so nothing overlaps it.

These need the WebAssembly module, which is loaded once any design has opened. `await unc.ready()` loads it sooner.
