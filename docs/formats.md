# The file types

Each has its own folder in `src/formats/`. What unc reads of each is below. How the files themselves are laid out has a page for each format, down to the bytes for those that aren't published:

| Page | Files |
| --- | --- |
| [Fusion](formats/fusion.md), [its design segment](formats/fusion-design.md), [its sketches](formats/fusion-sketches.md), [its joints](formats/fusion-joints.md) and [its exact shapes](formats/fusion-brep.md) | `.f3d` `.f3z` `.smb` `.smbh` |
| [SolidWorks](formats/solidworks.md) | `.SLDPRT` `.SLDASM` `.SLDDRW` |
| [Parasolid](formats/parasolid.md) and [all its nodes](formats/parasolid-schema.md) | `.x_t` `.x_b` `.xmt_txt` `.xmt_bin` |
| [FreeCAD](formats/freecad.md) | `.FCStd`, `.brep` as text |
| [STEP, IGES and BREP](formats/step.md) | `.step` `.stp` `.igs` `.iges` `.brep` `.brp` |
| [Meshes](formats/meshes.md) | `.stl` `.3mf` `.obj` `.ply` `.glb` |
| [DXF](formats/dxf.md), [G-code](formats/gcode.md), [zip](formats/zip.md) | `.dxf` `.gcode` `.zip` |
| [Onshape](formats/onshape.md) | what its web API gives. unc doesn't read it |

Fusion, SolidWorks and Parasolid all describe a body by faces on surfaces. [From exact shapes to triangles](formats/exact-shapes.md) has the formulas they share, and how a face is made of them.

The pages are meant to be enough to write a reader from, with no file at hand. To check that, readers for Fusion, SolidWorks and Parasolid were written from them alone, without looking at unc's code, and run on real files. What those got wrong or had to guess was then put into the pages. They also say what was confirmed on real files, what is a guess, what didn't work, and what nobody has worked out yet.

## Fusion: `.f3d`, `.f3z`

A `.f3d` is a zip holding the meshes Fusion last drew, so bodies come straight from those. Exact shapes are read too (`crates/fusion`): for bodies that were hidden when it was saved (the bigger ones when `loadHidden` asks), for telling measuring what each face is, and for rolling back, since Fusion keeps its modelling history in the file. A `.f3z` is a design with the ones it links to, drawn where they are placed, as many times as they are, and so are the ones those link to. A body that is another's copy says so (`copy`), and takes no memory of its own (`core/copies.js`). A component used more than once is written out once, and what was moved, given an appearance or switched off inside only one of its copies is so in that one alone.

Only the folder marked `[Active]` is read. A design can hold others, such as the simplified copy a simulation study works on, with a timeline and names of its own. One saved by an older Fusion may have no drawn meshes, and is drawn from its exact shapes instead (`undrawn.js`). There the design segment says where every part is, which are hidden, which were given an appearance, and which bodies a component still has, since a B-rep file keeps ones that are gone. Hundreds of its parts can be the same few screws, each in a B-rep file of its own, so files with the same bodies in them are meshed once, and their bodies are copies of one (`brepMesher` in `exact.js`). It rolls back as others do: each component's bodies by the history in its own B-rep file, and each part comes in at the step that made its occurrence.

What was moved, hidden or painted since it was put in has a record of its own, which starts with the path to it: the component, and the occurrences it is in (`pathRecords` in `undrawn.js`). One record lists those that still count, and the others are left over from before something was moved elsewhere. A path can go on into a linked design, so an assembly can have moved or hidden a part of one by itself (`settleInside` in `design.js`). A component that was hidden has `off: true`. What was hidden doesn't always say again which occurrences it is in, and then it goes by its path.

A face is painted with its own appearance, or its body's, or that of the body's physical material (`appearances.js`). Only an appearance's main colour and how see-through it is are read, not its pictures or how it shines.

The timeline follows the list of steps the design keeps, in its order (`inOrder` in `timeline.js`). A name that isn't on that list is part of another step. Rolled back, a component is left out until the step that brings it in.

Joints say which two parts they hold, where, and how far they can move (`joints.js`), and motion links tie joints together. They are found with the directory beside the design segment (`directory.js`), and placed once all linked designs are in, since a joint can reach into one. A part held still in its component goes where that goes. The constraints that newer designs can have beside joints are taken together, for what they leave a part free to do (`src/assembly/freedom.js`), and become the joint that does the same.

Which way is up comes from the design's saved front and top views (`readUpAxis` in `names.js`), so a design whose view cube was turned over stands as it does in Fusion.

Not read: designs an assembly links to that aren't in the archive (listed in `references`), and steps the file has merged away (rollback says so in its `note`). Components are always drawn where they end up, so a move or a joint changes nothing when rolled back. A step the file gives no name is called what it does where that is known, and "Unnamed step" where it isn't.

## FreeCAD: `.FCStd`

A zip of XML and exact shapes in OpenCascade's text form, meshed by OpenCascade. Features have their properties, rollback uses the shape each feature saved, and the Assembly workbench's joints are read, with their angle and length limits. Links to other documents are followed when those are beside it.

Shapes are exported to STEP with their own surfaces and curves.

Not read: shapes saved in binary form, and hidden shapes too large to mesh in reasonable time.

## SolidWorks: `.SLDPRT`, `.SLDASM`, `.SLDDRW`

Parts have the meshes SolidWorks draws with, a list of features with dimensions, their sketches' curves, and a Parasolid history (`crates/parasolid`) that rollback uses, and that a STEP export takes its true surfaces and curves from. Assemblies keep a copy of each part's mesh, with positions and mates, and nothing more exact: a STEP export has true surfaces for the parts whose own files are beside the assembly. Drawings only have a saved picture.

A sketch is drawn without its construction lines and what is projected into it from outside. A curve that can't be read isn't guessed at: its sketch's step says how many there are. The sketches of an assembly's parts come from the parts' own files, where those are beside it.

Not read: files from SolidWorks 2014 or older, a sketch's text, and what a feature's dialog holds beyond names and dimensions. Appearance colours are approximate, since the files name an appearance without giving its colour.

## STEP, IGES, BREP: `.step` `.stp` `.igs` `.iges` `.brep` `.brp`

Meshed by OpenCascade, with STEP's names, colours and assembly tree. There is no history in these.

A STEP file doesn't say which way is up. `core/up.js` guesses from the program that wrote it and which way its flat faces point: SolidWorks, Inventor and Creo files stand on whichever of Y and Z has more, and any other is Z up unless it is plainly a slab on its edge.

A STEP file larger than about 1.5 MB is divided into small ones that are meshed side by side ([how](architecture.md#big-step-files)). It comes out as it would in one go, with two small differences. How finely shapes are meshed goes by the size of the whole design, which unc then works out by itself. That is nearly always what OpenCascade makes of it, but may be off by a fraction of a percent where a spline is furthest out, and curved faces then have slightly more or fewer triangles. And a shape that OpenCascade can't mesh is left out and named in `hiddenBodies`, where in one go it would have ended the opening.

In an assembly, OpenCascade loses the colours of single faces, and the colours of solids that share a part with others. That is so in one go and in pieces alike.

## Parasolid: `.x_t` `.x_b` `.xmt_txt` `.xmt_bin`

What SolidWorks, NX, Solid Edge, Onshape and other programs built on Parasolid pass their exact shapes in: a few lines about the file, then a "transmit", as text or as binary with either end of a number first. The same reader as for SolidWorks' history (`crates/parasolid`) meshes it, with no need of OpenCascade, in a worker where there are any. Bodies have their names, the colours of their faces, how see-through they are and their density, where the program wrote those. An assembly has a component for each part or assembly in it, nested as they are, and a part that is there many times is drawn once and copied (`copy`). Edges with no faces are sketches. Shapes are exported to STEP with their own surfaces and curves.

A transmit is a list of nodes, whose layout changed over the years. Most files say how theirs differs from a base version's. The others only name their version, and `schemaText` in `src/kernels/parasolid-schema.js` has what changed in each.

Which way is up is guessed as for STEP.

Not read: files from versions of Parasolid older than 7, and faces that are meshes rather than surfaces (what newer programs make of a scan or a lattice), which are left out. A body with nothing else is named in `hiddenBodies`.

## Other CAD programs, through cadmpeg

[cadmpeg](https://github.com/cadmpeg/cadmpeg) reads these (`src/formats/cadmpeg/`). They are finished shapes as the program saved them, with names, colours and the assembly tree where cadmpeg knows them, and no timeline or sketches. Parts that lie in files of their own are read when they are beside the assembly, and named in `references` when they aren't.

| Program | Files | |
| --- | --- | --- |
| Inventor | `.ipt` `.iam` | |
| CATIA | `.CATPart` `.CATProduct` | an assembly only has its parts' numbers, so each is looked for under that name |
| NX, Creo | `.prt` | told apart by how the file starts; Creo adds a number, as in `.prt.5`. Not read: parts of Pro/ENGINEER 16 or older, and some of 2000 and 2001 |
| Solid Edge | `.par` `.psm` `.asm` `.dft` | |
| Rhino | `.3dm` | surfaces, solids and meshes |
| SketchUp | `.skp` | meshes, as SketchUp has no others |
| Alibre Design | `.AD_PRT` `.AD_ASM` | |
| IronCAD | `.ics` | |
| Shapr3D | `.shapr` | |
| Onshape | `.onshape-bundle` | |
| SolidCraft | `.solidcraft` `.sc` | |
| ACIS | `.sat` `.sab` `.smt` `.smb` | |
| Creo View, eDrawings | `.pvz`, `.eprt` `.easm` `.edrw` | |
| OpenUSD | `.usd` `.usda` `.usdc` `.usdz` | meshes |
| STEP, packed | `.stpz` `.stpA` | |

How much of a file cadmpeg knows differs with the program and its version. Faces it can't draw are left out and counted in `details`.

Of others it can so far only tell what they are, and for some find the picture saved in them: PRC, Revit, ZW3D and Vectorworks. Such a file opens as a design with no bodies, with `picture` and a `note` that says so, or fails with that note where it has no picture.

## STL: `.stl`

Text or binary. Faces and edges are found from the triangles, up to 400,000 of them. Taken as millimetres, as slicers do.

## 3MF: `.3mf`

Meshes with their colours, plates, and what the slicer saved about the print. A sliced file with only G-code inside is shown as its toolpath.

## OBJ, PLY, glTF: `.obj` `.ply` `.glb`

Meshes with colours. An OBJ takes its colours from the `.mtl` beside it. A `.glb` goes through three.js's own loader, so it needs `three`.

## 3DXML: `.3dxml`

What CATIA and 3DEXPERIENCE give a design to others in (`src/formats/3dxml/`): the assembly tree, and for each part the triangles of each face at their finest, with colours. One that isn't a zip has its parts in files beside it.

Not read: shapes saved in CATIA's own form (`UVR` in the file), which is what 3DEXPERIENCE writes unless told to export them as tessellated.

## JT: `.jt`

What NX, Teamcenter, Creo and others pass designs on in (`src/formats/jt/`), from versions 8, 9 and 10: the assembly tree with names, colours and where each part goes, and of each part the finest mesh that the file has, or its lines. A part with an exact shape (Parasolid) and no mesh is drawn from that. Parts in files of their own are read when they are beside the assembly, and named in `references` when they aren't. [How a JT file is laid out](formats/jt.md).

Not read: exact shapes in JT's own older form (JT B-Rep) or as ULP or STEP where a part has nothing else, pictures on surfaces, and notes and dimensions (PMI). A shape that can't be read is left out and counted in `details`.

## DWG: `.dwg`

AutoCAD's drawings (`src/formats/dwg/`), from its releases 1.4 to 2018 and later: each layer's lines as a sketch in the layer's colour, as for a DXF, with its blocks where they are put, and solids and meshes as bodies. Layers that are off or frozen are left out. A drawing that is only on its sheets shows the first that has something. cadmpeg reads the file, in a module of its own.

Not drawn: texts and dimensions, which are counted in `details`, points, and lines that never end.

## DXF, G-code: `.dxf` `.gcode`

A DXF gives each layer's outlines as a sketch. G-code gives the path the nozzle prints and the slicer's notes about it.

## Zip: `.zip`

A collection of the files in it. A zip inside it opens like a folder, one level deep and up to 256 MB, and the files macOS and Windows add are left out. Entries can be packed with Deflate, Zstandard or LZMA, or not at all.
