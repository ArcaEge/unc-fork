# How it fits together

```
src/
  index.js      createUnc and open: picks the format, runs it, finishes the design
  kit.js        what plugins build with
  core/         download, zip, names, progress, errors, timeline steps, workers
  kernels/      loads unc.wasm and cadmpeg's modules, and passes numbers in and out of them
  occt/         OpenCascade in a worker, for FreeCAD, STEP, IGES and BREP
  assembly/     joints and dragging
  measure/      curves, faces, distances, the gaps between two parts, mass
  export/       writes bodies as 3MF and STL, and through cadmpeg as the rest
  formats/      one folder for each kind of file
crates/
  geometry/     surfaces, meshing a face, bodies from triangles, distances
  fusion/       Fusion's exact shapes and their history
  parasolid/    Parasolid files, and SolidWorks' exact shapes and their history
  wasm/         the functions JavaScript calls; everything above in one module
cadmpeg/        cadmpeg's writers as modules of their own
cadmpeg-readers/  cadmpeg's readers, made of a newer cadmpeg
cadmpeg-drawings/  its reader of DWG drawings, made of a newer one still
types/          the public API's types, written by hand
```

## What happens when a file opens

1. `open` finds the format from the name (or `format`, or a source's `kind`).
2. The file downloads while `unc.wasm` loads.
3. The format's `open` turns the bytes into a design.
4. `core/finish.js` fills in what every design has: each step's kind, title and labels, the unit, `mechanism()`, `properties()` and `export()`.

A zip gives a collection, and each entry goes through the same steps when it is opened.

## Rules that keep it apart

- A format knows only its own files. It imports nothing from another format; what two need goes in `core/` or `kernels/`, and a file inside a file goes through `ctx.read`.
- Nothing outside `formats/` knows a format's name but the list in `index.js`.
- Nothing touches the page. Progress and errors are data or plain sentences, never HTML.
- Files that run in a worker reach only relative imports, because a page's import map doesn't apply there.

`npm run check` checks the first, second and last.

## Rust

JavaScript reads the containers and the text; Rust does the arithmetic on exact shapes, where there is a lot of it, and unpacks Zstandard. The two pass flat lists of numbers through the module's memory: `src/kernels/shared.js` with `crates/wasm/src/shared.rs`, `fusion.js` with `fusion.rs`, `parasolid.js` with `parasolid.rs`, `zstd.js` with `zstd.rs`. Change both sides of a pair together.

The module takes `sin`, `cos` and the rest from JavaScript, and the code keeps its sums in a fixed order, so the same file gives the same triangles everywhere, to the last bit. That is what makes it possible to check a change by comparing results.

## cadmpeg

[cadmpeg](https://github.com/cadmpeg/cadmpeg) reads and writes many CAD programs' files through one description of a design, CADIR. `cadmpeg/` makes WebAssembly modules of what writes files, and `cadmpeg-readers/` of what reads them. They are apart because each export was checked in other programs with the cadmpeg it is made of, while a newer one reads far more. All of it at once would be 150 MB, so each has only what one format, or a few small ones, need to be read or written (`src/kernels/cadmpeg-modules.js`), and is only fetched for a file or an export that asks for it. It works in a worker, which ends when it is done, as WebAssembly never gives memory back (`src/kernels/cadmpeg-room.js`).

- Writing: `export/solids.js` turns a body into a flat list of numbers, `cadmpeg/src/solid.rs` makes a CADIR document of those, and one of cadmpeg's writers makes the file. Change the two together. Most formats are stricter than STEP: `plain.js` gives them a shape for each solid, with fewer kinds of surface, and `seams.js`, `cadmpeg/src/images.rs` and `seam.rs` give FreeCAD and Rhino what they want where a surface meets itself. A body that a writer refuses, or leaves a face out of, is written again with flat faces, so that none is ever missing (`export/cadmpeg.js`).
- Reading: `cadmpeg-readers/src/read.rs` says what a file holds and meshes a few faces at a time, and `src/formats/cadmpeg/` makes a design of that. A face that can't be meshed is taken from the mesh that the file has of itself, where that says which of its triangles are the face's: those are far coarser, so no other face is. A face needs all of its edges, so one whose curve can't be read gets a line along where its two faces meet (`mend.rs`), for drawing only. CATIA hardly ever says the curve, and an exact one for each edge takes several times as long as all else, so there a file is first read with such lines and only read again, with exact curves, for an export. A big CATIA part also shows within a second or two by the mesh that it has of itself (`glance`), until the exact shape is there. What a reader or the mesher still leaves out is counted, and the page says so beside the file. Where the meshing takes long, up to three more workers help, leaving a core for the page. They don't read the file: each gets a copy of the first one's memory, which is all that a module knows between two calls. A body's exact shape comes as the numbers that `export/kernel-shape.js` takes (`shape.rs`), so it is placed and exported like any other's. cadmpeg is also tried on a SolidWorks or Fusion file that unc's own reader can't draw (`core/instead.js`).
- Drawings: `cadmpeg-drawings/` has only DWG, which the cadmpeg that the other readers are made of can't read. It uses their source files as they are. Most of a drawing is lines, tens of thousands of them, so `lines.rs` walks through its blocks itself and gives each layer's in one piece. To move the other readers on to the same cadmpeg, check every format again and then make the two folders one.

`scripts/build-cadmpeg.mjs` says which commits of cadmpeg are built, and `patches/` in each folder has what is changed in it. In all three:


- `no-json.patch`: the JSON reader for every kind of record, half of a module's size, is left out, and no checksum is made of what is read

In `cadmpeg/`:

- `clock.patch`: the page says what time it is, as WebAssembly has no clock
- `step-shapes.patch`: a ball whose edge is only its seam keeps its surface, and a body's colour is put on the body rather than on each of its faces
- `freecad-curves.patch`: FreeCAD's files have the curves on surfaces that it needs to draw them, and the empty lines it skips

In `cadmpeg-readers/`:

- `rhino-joined.patch`: an edge made of several curves, in a Rhino file, lies on one. Objects that are hidden are only read where nothing else is there to show, and a copy that is larger than its original may be off by as much more, where it was thrown away
- `long-strips.patch`: how faces are meshed. A long thin face, such as a thread's or a spring's, is cut across from one side to the other: cut into ears it took tens of seconds and came out folded. A circle has as many sides as the angle asks for, at any size. A spline that turns sharply in one place doesn't make the whole face that fine, and one that is folded has a line of the mesh along each fold. A face that is only a line isn't counted as missing, and one whose outline runs backwards on a surface with ends, as a tube has, is what is inside of the outline and not all the rest. An edge that is a line of points is taken as it is, and may be a little off its faces
- `catia-many-bodies.patch`: what the bodies of a CATIA file share isn't read again for each, and in a file of many thousands of faces no edge is compared with every surface or every other edge. While a file is only read to be drawn, `mend.rs` gives its edges their lines, and what only matters to an exact shape is left out; `shown` gives just the file's own mesh
- `creo-loops.patch`: which of a Creo face's loops goes round it isn't always certain, and such faces were left out. The one that reaches widest is taken

In `cadmpeg-drawings/`:

- `dwg-links.patch`: in a DWG from before AutoCAD 2004, a thing can say that the next is simply the one with the next number. That was taken as there being none, and lines of many points ended after the first

## Workers

Fusion's and SolidWorks' histories are read in workers, since one state can take seconds. `core/worker-client.js` is the page's side of it. Where there are no workers (Node), the same code runs in place.

A Fusion design has a crew of its own (`formats/fusion/crew.js`). One worker reads the history and answers for it. When a state has a lot of faces to mesh, up to three more help, leaving a core for the page. They never see the file: each is lent some faces with all it takes to mesh them (`crates/fusion/src/jobs.rs`), so they need little memory. The worker keeps only the histories last asked about open, up to 16 MB of them, and is sent one again that it has let go of: an assembly can have hundreds. A helper that fails or doesn't answer is done without. `design.dispose()` ends the crew and gives its memory back.

A Parasolid file's bodies are meshed by up to four workers, each but the first with a copy of the first one's memory. A body of thousands of faces is shared out about a thousand at a time (`PIECE` in `formats/parasolid/read.js`) and put together after (`joinedBody` in `kernels/parasolid.js`), so that no worker has all of a big one to hold or to do.

## Rounder meshes for drawing

`core/rounded.js` with `crates/geometry/src/round.rs` divides the triangles of a body that is drawn until its curves are as round as is wanted. It is a step of its own, after a format has read a body, because most meshes come from the file (Fusion, SolidWorks) or from OpenCascade, and both stop at about 24 sides a turn. A face that is a cylinder, cone, ball or ring is found as the gap check finds it, and new corners are put exactly on it. Others follow their normals. Sides are divided and never triangles, so what was closed stays closed, and a flat face around a hole has its triangles laid anew where the rounder rim runs past a corner.

## Exact shapes in an export

A body doesn't carry its exact shape, since it is only wanted when it is exported. A format that can read one says how with `giveExact(body, read)`, or `exactFrom(design, read)` for every finished body (`core/exact.js`). Fusion's comes from the worker that has the history (`Sab::shape` in `crates/fusion/src/shape.rs`), as numbers that `export/kernel-shape.js` turns into the shape that is exported: vertices, edges with their curves, and shells of faces with their surfaces. SolidWorks' comes the same way from the part's Parasolid history (`crates/parasolid/src/shape.rs`). A curve where two surfaces meet, and a fillet's surface, have no formula there, so points are put on them exactly (`level.rs`) and a spline goes through those. A finished part is drawn from SolidWorks' own mesh, so its shape is only used where it holds as much in the same place (`core/mass.js`): the mesh may be of another configuration. FreeCAD's is read from OpenCascade's text (`formats/freecad/brep-shape.js`). `export/solids.js` gives some surfaces another way than they are given, because OpenCascade reads those wrong: an offset of a surface that closes becomes a spline, and a ball with only holes in it has its axis through one. A body whose edges only fit loosely says by how much (`loose`), and its part states that as its accuracy. A shape that can't be read or written in full is made of flat faces instead, from the mesh (`export/facets.js`).

A part's shape is written once however often it is there. `export/same.js` tells whether two parts are the same: one shape read twice has its points, directions and numbers in the same order, so three points far from each other give the move between them, and all the rest have to agree with it to a hundred-thousandth of a millimetre. A mirror image is another shape. Parts that differ only in names or colours are products of their own with the same shells.

## What is kept while rolling back

Each step that has been shown is kept, so that going back to it is immediate, within a limit for the whole tab: 3 GB, or less where the device says it has little memory (`core/kept.js`). A body that a step leaves as it was is kept once however many steps show it. A worker names each body by all its numbers (`printOf`), so the page needn't compare them. Past the limit the steps furthest from the one being shown go, those behind it sooner than those ahead, and are meshed again if they are gone back to.

Browsers don't tell a page what it takes, so it is added up: the meshes kept, the memory of each worker's WebAssembly module, the drawn step three times over (as read, as drawn, and on the graphics card) and 256 MB for the page itself.

## Work done ahead

Once a Fusion design is open and the page is idle, its history is read and the faces of a few likely steps are meshed, so that the first rollback is quick (`core/background.js`, `getReady` in `formats/fusion/rollback.js`). A rollback that is asked for goes first. Opening another file, calling off the opening or `dispose()` stops it. It is left out for big files on a device short of memory, and in Node.

The gaps between an assembly's parts are measured in up to six workers (`measure/clearances.js`), leaving two cores free, which are kept for 20 seconds after. The page finds the pairs whose boxes are near, and gives each worker the next pair when it is done with one, with those of the two parts that it doesn't have yet. A part's surfaces are only worked out once in each, and it is let go after its last pair. A worker that fails is done without.

OpenCascade has a worker too, and up to two more while big FreeCAD shapes wait for it (`occt/mesher.js`), as far as the device has cores and memory for them. The pieces of a big STEP file get up to eight. The first worker compiles OpenCascade and hands it to the others, so it is fetched once.

## Big STEP files

OpenCascade works on one core, in at most 2 GB, and slows down by the square of an assembly's parts, so a STEP file of more than about 1.5 MB is divided (`formats/step/pieces.js`, with `split.js` in a worker of its own):

1. `graph.js` finds the file's records and what refers to what, as places in the file's bytes.
2. OpenCascade is given an *outline*: all of the file but its shapes, each of which is a triangle instead, whose size says which it is (`stand-in.js`). That gives the tree, the order, the names and the colours just as OpenCascade makes them, and where each triangle ended up says where the shape goes. So nothing here has to know what OpenCascade makes of products, units and styles. Anything unusual is left in the outline as it is, and comes out meshed.
3. The shapes are written to small files of about 1 MB each, some to a file, and meshed by as many workers as there are. One that is used several times, or that the file has several copies of, is meshed once.
4. A solid that is most of the file is divided too, by its faces (`share.js`), where every edge has a face on both sides and all agree on which way is out. How OpenCascade divides an edge goes by the curved faces beside it, so each part has those around its own as well, and throws them away. Its faces are coloured by number (`numbers.js`), to be put back in order (`join.js`). Where two parts don't meet all the same, the faces between them are meshed again together, and in the end the whole solid is.
5. What a piece doesn't give is tried by itself, and only then left out and named. If anything else fails, the whole file is meshed in one go, as small ones are.

How finely everything is meshed is a share of the whole design's size, which no piece can tell. `bounds.js` works it out as OpenCascade does, quirks and all: a box around each face, which for a spline goes around the points that shape it. A big assembly's outline takes a while, so the meshing starts by where the file's own tree seems to put things (`places.js`), and starts over if the outline says otherwise. Where the outline would be waited for, it is done as several, each with some of the shapes.

A worker whose OpenCascade has grown past 600 MB, or has failed, is replaced before its next piece, since WebAssembly's memory never shrinks.

## What is kept

Rolling a Fusion design back meshes only the faces a step changed. The rest come from the faces meshed for other steps, up to 128 MB of them for all open files, the least recently used going first (`crates/fusion/src/kept.rs`). A face is looked up by everything its mesh is made from, so a kept one is always the one that would have been made. Anything new that meshing a Fusion face depends on has to go into `key_of` in `crates/fusion/src/jobs.rs`.
