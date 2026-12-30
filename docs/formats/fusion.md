# Fusion files: `.f3d` and `.f3z`

Autodesk hasn't published how these are laid out. What follows was worked out from files, and is split over three pages:

- this one: the archives, and the scene with the meshes Fusion last drew
- [the design segment](fusion-design.md): components, occurrences, bodies, the timeline, parameters and appearances
- [the exact shapes](fusion-brep.md): the `.smb` and `.smbh` files and the modelling history in them

Unless a line says otherwise, it was seen to hold in every file it was tried on. "Inferred" means the files fit it but nothing proves it. [What isn't known](#what-isnt-known) is at the end of each page.

Numbers are little-endian unless a line says otherwise, `u32` is an unsigned 32-bit integer, `i32` a signed one, and lengths are in centimetres. That is Fusion's internal unit whatever units a design shows.

## The two archives

An `.f3d` is a zip with one document in it. An `.f3z` is a zip with a design and the designs it links to.

### `.f3z`

| Entry | What it is |
| --- | --- |
| `Manifest.json` | `root` is the name of the `.f3d` that was exported |
| `DesignDescription.json` | `designDescription.designGraphs[].designObjects[]`, each with a `relativePath` (the `.f3d` in the archive) and a `displayName` or `friendlyName` |
| `*.f3d` | one for each design, each a whole `.f3d` |
| `pim.zip` | in some; not read |

The names of the `.f3d` entries are made up by the export. What a person called a design is in `DesignDescription.json`.

### `.f3d`

Nearly every entry is packed with Zstandard (zip method 93), which many zip readers don't know. A few are stored. The times on the entries are the only dates in the file, and are local times with no zone.

At the top:

| Entry | What it is |
| --- | --- |
| `Manifest.dat` | binary, strings after their `u32` length: the kind of document and the name of its main folder |
| `Properties.dat` | a `u32` length, then JSON. Newer files have `{"docstruct": {"version", "type", "subtype", "attributes"}}`, with a `type` of `part-design`, `assembly-design` or `hybrid-design` and a `subtype` of `part-standard`, `assembly-standard` or `hybrid-standard`. In others it is `{}`, or has only `OldVersionUris` |
| `ComponentReferenceData.json` | often just `{}` |
| `RedirectionsStream.dat` | JSON: which other designs this one links to, see [Linked designs](#linked-designs) |

Everything else is in folders, one for each asset of the document. The design's folder has a name ending in `[Active]`, such as `FusionAssetName[Active]`. Others can sit beside it: an animation, toolpaths (`Toolpath/Iron.Document/`), a simulation model, its studies and their meshes. A simulation model is a whole simplified copy of the design, with its own scene, timeline and names. Reading whichever segment comes first in the archive can therefore give the wrong design, so only the `[Active]` folder counts.

In that folder:

| Entry | What it is |
| --- | --- |
| `OGS.BlobFolder/OGS/DefaultScene/world` | the scene: what is drawn, where, and in which colour |
| `…/DefaultScene/stream_mesh_000` | the vertices and indices the scene points into |
| `…/DefaultScene/Fusion_mesh_000` | the same for the packed layout of late 2026 and after |
| `FusionDesignSegmentType1/BulkStream.dat` | [the design segment](fusion-design.md). In a design first made in an older Fusion the folder is `Design1` |
| `…/MetaStream.dat` | beside each `BulkStream.dat`: a directory of that segment: [every class, and where each record is](fusion-design.md#the-directory) |
| `FusionBrowserSegmentType1/`, `FusionACTSegmentType1/` or `ACT1/` | the browser tree and the change log's segment. Not decoded |
| `Breps.BlobParts/BREP.<guid>.smb` and `.smbh` | [the exact shapes](fusion-brep.md) |
| `TSplines.BlobParts/TSpline.<guid>.tsm` | the sculpted (T-spline) bodies of forms. Only there in a design with a form in it. Not decoded |
| `ProteinAssets.BlobParts/ProteinAsset.<guid>.protein` | [appearances and physical materials](fusion-design.md#appearances-and-materials) |
| `DesignConfigurationTable.BlobParts/` | `.dsgcfg` and `.dsgcfgrule`, in nearly every design, with or without configurations. Not decoded |
| `Images.BlobParts/` | pictures used in the design (canvases, decals) |
| `Previews/big.png`, `small.png` | thumbnails, one or both |
| `Manifest.dat` | as at the top, for this asset |

A design saved by an older Fusion can have no scene at all. unc then draws it from its exact shapes, with the design segment saying where each part goes.

### Linked designs

`RedirectionsStream.dat` has `designs[]`, with `targetFileName`, `displayName`, `lineageUrn` and `versionUrn` for each, and `references[]`, each with `from`, `relativePath`, a `type` of `XREF` and `properties[].neutronRole.value`. That last one is a GUID, and it is how the design segment names the linked design. In a design that links to nothing `references` can be `{}` where a list is expected.

An `.f3d` exported by itself still lists its links, with none of their files. All that can be done then is to say what is missing.

## The scene

`world` is a serialized scene graph. Only as much of it is read as it takes to find the meshes, so this isn't a full grammar of it. It is enough to draw everything Fusion last drew.

### Labels, and how to find them

The reader doesn't walk the file's structure. It scans for **labels**: known names written as strings, a `u32` count of characters and then UTF-16. The bytes of `Face` look like this:

```
04 00 00 00  46 00 61 00 63 00 65 00
```

Try every byte position. A label starts there when the `u32` is the length of a known label and the characters match it. A quick test first saves nearly all the work: bytes 1, 2, 3 and 5 are zero. After a match go on from the next byte, not from the label's end. One pass gives every label in the order of the file, and that order carries the meaning.

In the rest of this page, for a label:

- its **start** is the position of its length
- its **end** is the first position after its last character

`Face+49` below means 49 bytes after the end. `Instance−13` means 13 bytes before the start.

Other things written in the same way:

| What | How to tell it |
| --- | --- |
| a node's id | a string of exactly 16 characters, `0`–`9` and `A`–`F`. Some files have `0x` and lower-case hex digits instead, 11 or 12 characters in all. unc only knows the first kind |
| an appearance's id | a GUID in capitals, 36 characters, then `_Post2015` any number of times. So the length is 36 + 9 × n. Accept up to 65536 characters |

Fusion adds that ending again each time a design is converted, and there can be well over a hundred. A reader that limits the length of a string must allow for it, or those bodies lose their colour. The GUID alone is the id to compare by.

### What the labels say

A label is written **before** the mesh it describes, or **after** the group it closes.

| Label | Says |
| --- | --- |
| `Face`, `Edge` | the next mesh is a face or an edge of a body |
| `SketchCurve` | what comes next is a sketch curve: a mesh of one line, or [the curve itself](#sketch-curves) |
| `ProfileFace`, `ProfileEdge` | the filling and the outline of a closed sketch profile. An outline goes along the sketch's own curves again, so it isn't needed |
| `SketchConstraint`, `SketchDimension` | glyphs, not drawn by unc |
| `OriginPlane`, `OriginAxis`, `OriginPoint` | the origin's own geometry |
| `WorkGeometryClientType` | a mesh of construction geometry |
| `FTextNode` | text |
| `OgsSimpleMesh` | a mesh, see [mesh records](#mesh-records) |
| `Body`, `Sketch3D` | closes a group: the faces and edges since the last close are this body's, the curves are this sketch's |
| `Component` | closes a component's world, see below |
| `Instance` | an occurrence: places the component's world just closed |
| `SingleNodeWorld` | opens a component's world |
| `TransformAttribute` | a placement for what comes next |
| `VisibilityAttribute` | whether what comes next is shown |
| `FProteinEffectAttribute`, `FPrioritizedProteinAttribute` | an appearance for what comes next |
| `ConstructionPlaneName`, `OriginPlaneName`, `OriginAxisName`, `OriginPointName` | whose the construction meshes since the last such label are |

### Fields beside the labels

| Field | Where | Type |
| --- | --- | --- |
| a component's id | `Component−13` | `u32`, **big-endian** |
| an occurrence's id | `Instance−13` | `u32`, **big-endian** |
| a placement | `TransformAttribute+5` | 16 floats, column by column |
| a visibility mask | `VisibilityAttribute+0` | `u32`. Zero is hidden |
| an appearance's id | `FProteinEffectAttribute+5`, `FPrioritizedProteinAttribute+5` | string |
| a world's node id | the first node id within 120 bytes after `SingleNodeWorld` | string |
| a plane's name | the first string of 1 to 64 printable characters within 240 bytes after `ConstructionPlaneName` | string |

These ids are the same numbers the [design segment](fusion-design.md) uses, little-endian there.

A placement `m` puts a point at

```
x' = m[0]·x + m[4]·y + m[8]·z  + m[12]
y' = m[1]·x + m[5]·y + m[9]·z  + m[13]
z' = m[2]·x + m[6]·y + m[10]·z + m[14]
```

It is a real one only when `m[3]`, `m[7]` and `m[11]` are 0, `m[15]` is 1, all are finite, and the three columns have a length of 1 to within 0.001. Otherwise ignore it.

### Reading it, in order

Go through the labels once, with this state:

- a stack of **frames**, one for each component's world that is open. The outermost is the root component's. A frame has groups (a component's own bodies, sketches and planes), child frames and links
- the group being filled
- lists of faces, edges, curves and construction meshes not yet claimed
- `role`: what the next mesh is. `appearance`, `material` and the position of the last `TransformAttribute`
- `hiddenAt`, where the last visibility mask of zero was, and `drawnAt`, where the last label with a role was

| At | Do |
| --- | --- |
| `FProteinEffectAttribute` | set `appearance` |
| `FPrioritizedProteinAttribute` | set `material` |
| `TransformAttribute` | remember where its matrix is |
| `VisibilityAttribute` | if the mask is 0, set `hiddenAt` |
| a role (`Face` to `WorkGeometryClientType` above) | set `role` and `drawnAt`. A `Face` takes `appearance` for its own. Clear `appearance` in any case. For a `Face`, `Edge` or `ProfileEdge`, try the [packed record](#packed-meshes-late-2026-and-after). If there is one, add the mesh as below and clear `role` |
| `VertexFormat` | keep the format, if it is [written out](#vertex-formats) there |
| `CircleArc<double>`, `FEllipseArc<Precision>`, `FNurbsCurve<Precision>` | after a `SketchCurve`: [read the curve](#sketch-curves), add it to the curves and clear `role`. What has no label of its own after it, such as the lines of a dimension, isn't part of it |
| `OgsSimpleMesh` | read the record. If `role` is set, add the mesh: a `Face` to the faces with its appearance, an `Edge` to the edges, a `SketchCurve` to the curves, `WorkGeometryClientType` to the construction meshes. Then clear `role` |
| `Body` | make a body of the faces and edges since the last close. What is left in `appearance` is the body's, and `material` its material. It is hidden if `hiddenAt` is after `drawnAt`. Clear all of them and `role`. No faces, no body |
| `Sketch3D` | make a sketch of the curves, placed by the last `TransformAttribute`. Keep it even if it is empty, since sketches are matched to their names by order |
| `ConstructionPlaneName` | make a plane of the construction meshes: triangles are its filling, lines its outline |
| `OriginPlaneName`, `OriginAxisName`, `OriginPointName` | drop the construction meshes |
| `SingleNodeWorld` | close the group, then push a frame, or copy one (below) |
| `Component` | only if an `Instance` starts within 400 bytes, before any other `SingleNodeWorld` or `Component`: close the group, pop the frame and keep it as *just closed*, with its component's id |
| `Instance` | if a frame was just closed, place that. If not, this is a linked design's place: add its id and matrix to the frame's links |
| the end | close the group |

A mesh with no label before it isn't part of a body. Joint origins draw a small disc that way, and so do constraint glyphs. Counting such a disc as a face gave bodies a stray circle.

### Components and occurrences

A component's content is drawn in its own coordinates, between `SingleNodeWorld` and `Component`. The `Instance` that follows places it in the world around it. Worlds nest as assemblies do. What is outside every world belongs to the root component.

In the files looked at for this, the root component is in a world of its own too. Its content is then one level down: the outermost `SingleNodeWorld` is closed by the root's `Component`, and the `Instance` after that is the root's own occurrence, the design segment's `rootInstance`. It isn't moved, and it isn't a step in any [override's path](#overrides).

`Component` labels also stand where no world ends: one near the start of the root's world and one at the very end of the file. In those the `Instance` doesn't come right after. In one that ends a world it starts about 200 to 300 bytes on. Without a limit, an assembly made only of linked designs goes wrong: the first linked occurrence is taken for the end of the root's world. (unc has no such limit. It places that linked design by the design segment instead.)

An occurrence's placement is the last `TransformAttribute` before it, if its matrix starts less than 300 bytes before `Instance`. Otherwise the occurrence was never moved. The occurrence is hidden if `hiddenAt` is after that matrix.

**A component placed more than once is written out once.** The world of a later placement has the first one's node id and, right where that string ends, `WorldSerializerEndMark` instead of content. Copy the first one's frame, with everything nested in it. The `Instance` that places the copy follows, with no `Component` between.

A linked design's occurrence has an `Instance` with no world closed before it. Its content is in another file.

### Sketches

The curves of a sketch are in its own 2D coordinates, and the last `TransformAttribute` before `Sketch3D` puts them in the component's.

Most sketches then move with their component, as bodies always do. Some are already in the design's coordinates. Nothing found so far in the file says which, so unc tries both. It counts the sketch points that fall inside the box round the component's placed bodies, grown by 0.5 cm, once with the component's placement applied and once without. It applies the placement unless that puts fewer points inside. This is a guess that can go wrong for a sketch far from every body.

### Sketch curves

Fusion makes the points of a curve only when it draws it. In the scene every curve but a straight line is written as what it is, exactly. A reader that looks for meshes alone finds the lines, and none of the arcs.

Counting from the end of the `SketchCurve` label:

| At | What |
| --- | --- |
| +49 | six doubles: the lowest and the highest corner of the curve's box |
| +97 | two bytes, 0 and 1 |
| +99 | the label that says what it is |

If the points that Fusion last made are there too, a `SimpleMesh` label is at +50 instead, and the box, the two bytes and the curve's own label come after that. So find the curve's label, and the box is 50 bytes before it. A straight line has an `OgsSimpleMesh` at +54, with two points.

After the curve's label comes a node's id, and right after that:

| `CircleArc<double>` | |
| --- | --- |
| `u32` | 120 |
| 2 doubles | 0 and 1 |
| double | the radius |
| 3 doubles | the centre C |
| 3 doubles | the normal N |
| 2 doubles | the angles it goes from and to, a and b. a is 0 |
| 3 doubles | the point S where it starts |

```
P(t) = C + (S − C) cos t + N × (S − C) sin t      for t from 0 to b − a
```

| `FEllipseArc<Precision>` | |
| --- | --- |
| 3 doubles | the centre C |
| 2 doubles | two radii, r₁ and r₂ |
| 3 doubles each | their directions, d₁ and d₂ |
| 2 doubles | the angles it goes from and to |

```
P(t) = C + r₂ d₂ cos t + r₁ d₁ sin t
```

| `FNurbsCurve<Precision>` | |
| --- | --- |
| `u32` | the degree |
| `u32` | how many control points, n |
| 3n doubles | the control points, not multiplied by their weights |
| `u32` | how many knots, n + degree + 1 |
| doubles | the knots, each as often as it counts |
| 2 bytes | both 1 if there are weights, or both 0 |
| n doubles | the weights, if there are any |
| double | 1e-9, a tolerance |
| `u32` | 120 |
| 2 doubles | the knots' values where the curve starts and ends |

[The formula for a point](exact-shapes.md#b-splines) is on another page. 120 seems to be how many pieces Fusion makes of it.

Arcs and splines worked out so fill the box the file gives, to within 2%, in every one of some 3,000. Of five ellipses four do. The fifth, a whole one, is given in another plane than its box and its points are in, and why isn't known. So compare with the box, and take the kept points where they are there and the curve doesn't fit.

**The kept points**: a `SimpleMesh` label, an id, six floats for a box, a byte, then `VertexFormat` and its id (and the format, if it is [written out](#vertex-formats) here). Then a `u32` for the primitive type (3), a byte of 1, `VertexBuffer` with an id, two bytes, and `VertexFormat` with its id again. From the end of that id the vertices are at +8 and +12, as in a [mesh record](#ogssimplemesh).

A sketch with nothing but its origin point has no `SketchCurve` at all, and is empty in Fusion too.

This is only what a sketch looks like. What it is made from, with its constraints and dimensions, is in the design segment, and has [a page of its own](fusion-sketches.md).

### Hidden things

A mask of zero means hidden, with two exceptions:

- the mask on an occurrence of a linked design is always zero, and says nothing
- a hidden body usually has no mesh in the scene at all. It is known from the design segment, and drawn from its exact shape

And one thing is hidden with nothing in the scene to say so: the sculpted bodies of a form. Fusion shows them only while the form is being edited, but they stay in the scene with a mask of 15 and all their meshes, where they were before any later step moved what was made of them. The design segment says [which bodies those are](fusion-design.md#sculpted-bodies).

### Which appearance wins

1. the face's own (`FProteinEffectAttribute` before `Face`)
2. the body's (the same before `Body`)
3. one given to an occurrence round it, by an override (below), the innermost first
4. the look of its physical material (`FPrioritizedProteinAttribute`, before the body's faces)

### Overrides

A joint or a drag moves an occurrence, and an appearance or a light bulb can be set on an occurrence inside another. Then the scene keeps the original and adds an override, after all the content:

| Label | What follows |
| --- | --- |
| `OverrideTransformAttribute` | 5 bytes on, a placement: where the occurrence is **in the whole design**, not in the component around it |
| `FOverrideProteinEffectAttribute` | 5 bytes on, an appearance's id |
| `OverrideVisibilityAttribute` | right after it, a `u32` mask |

Each has a path that says what it is about:

1. the label `PersistentPassiveNodePath`, within 400 bytes of the override's label, or of the end of the appearance's id
2. the next node id, within 120 bytes of that
3. right after the node id, a `u32` count of steps
4. that many steps of 12 bytes. The id is the last 4 bytes of each, **big-endian**

The steps go from the outside in: the root component, an occurrence in it, that occurrence's component, an occurrence in that, and so on. So the ids to keep are the first, for the root, and then every second one: steps 1, 3, 5 and so on, counted from 0. A path with an odd count ends on a component, and names something in that component's own content rather than an occurrence. unc skips those, and any count under 2 or over 128.

The path is what tells copies apart. An occurrence's own id isn't enough, since every copy of the component it is in shares it. Going by the id alone moves the part in all copies, or in the wrong one.

### Putting everything in place

Once all is read, go from the outside in. For each occurrence, with `outer` the matrices of the occurrences round it, innermost first:

- if its path has an override of its place, its content is moved by **that alone**. It is already the design's
- otherwise its content is moved by its own placement, then by each of `outer` in turn

That list of matrices is `outer` for what is inside it. An override of the light bulb replaces what `VisibilityAttribute` said. Hiding an occurrence hides all that is in it.

### Construction planes

A plane is drawn as a triangle mesh and an outline, both after `WorkGeometryClientType`, and then a text node with its name. The origin's planes, axes and point are drawn in the same way, with names of their own.

## Mesh records

### `OgsSimpleMesh`

| At | Type | What |
| --- | --- | --- |
| `OgsSimpleMesh+24` | `u32` | primitive type, as Direct3D numbers them: 2 line list, 3 line strip, 4 triangle list, 5 triangle strip |
| +31 | string | `VertexFormat` |
| right after | string | the format's id. At most 64 characters. Call the end of it `q` |

#### Vertex formats

The first time an id appears in the file, the format is written out there. Everything later with the same format has the id alone. The `u32` at `q + 4` tells them apart: it is the first element's type, or zero where nothing is written out.

**That first time isn't always in an `OgsSimpleMesh`.** Text and glyphs have `VertexFormat` labels of their own, laid out the same from the label on, and a mesh further on can depend on one. So go through every `VertexFormat` label in the file, whatever it is in. Outside a mesh record, take it as written out only when the `u32` at `q` is 1 to 16 and the one at `q + 4` is 1 to 3. A reader that only looks in mesh records draws most files whole, and in others loses many sketch curves and construction planes with no error.

Where it is written out:

| At | Type | What |
| --- | --- | --- |
| `q` | `u32` | how many elements, `n`. unc takes at most 16 |
| `q + 4 + 24k` | `u32` | element k's type: how many floats it has, less one |
| `q + 8 + 24k` | `u32` | its semantic. 1 is the normal. The position is always the first three floats |
| `q + 12 + 24k` | `u32` | where it starts in the vertex, in floats |

A vertex is as many floats as the largest offset + type + 1. Remember that and the normal's offset under the format's id, and move `q` on by 4 + 24n.

Then, whether it was written out or not:

| At | Type | What |
| --- | --- | --- |
| `q + 8` | `u32` | where the vertices start in `stream_mesh_000`, in bytes |
| `q + 12` | `u32` | how many bytes of them, a whole number of vertices |
| `q + 16` | byte | 1 when there are indices |
| `q + 17` | string | with indices, `AIndexBuffer` |
| right after | string | an id. Call the end of it `r` |
| `r + 5` | `u32` | where the indices start in `stream_mesh_000`, in bytes |
| `r + 9` | `u32` | how many bytes of them. Each is a `u32` |

Vertices are floats and indices count from the mesh's own first vertex. With no indices the vertices are used in order. In a strip, triangle *k* is corners *k*, *k*+1, *k*+2, and for odd *k* it is *k*+1, *k*, *k*+2, so that all wind the same way. Drop a mesh whose range runs past the stream or whose index runs past its vertices.

### Packed meshes (late 2026 and after)

Newer versions give a face or an edge no mesh node of its own. Its record holds the mesh instead, and the design's folder has `Fusion_mesh_000`. Counting from the end of the `Face`, `Edge` or `ProfileEdge` label:

| At | Type | What |
| --- | --- | --- |
| +49 | `u32` | the layout: 6 is points with normals, as a line strip. 7 is points with normals and texture coordinates, as indexed triangles |
| +53 | `u32` | zero |
| +57 | `u32` | where it starts in `Fusion_mesh_000`, in bytes |
| +61 | `u32` | how many position values, `p`. A multiple of 3, not zero |
| +65 | `u32` | how many normal values, the same as `p` |
| +69 | `u32` | layout 7: how many texture values, `t`. A multiple of the number of points |
| +73 | `u32` | layout 7: how many indices, a multiple of 3 |

There are p / 3 points. Each is whole: 3 floats of position, 3 of normal, then t / (p / 3) of texture. The indices, `u32`, follow the last point.

If any of the tests in the table fails, it isn't a packed record, and the mesh is an `OgsSimpleMesh` further on. A file can have both kinds, with sketches still in the older one.

## How this was worked out

- The labels and strings are plain text. The offsets beside them came from comparing many meshes in one file, then the same records in files from other versions.
- Positions were checked against the exact shapes, which are a second and independent record of the same bodies. Surface areas agree to within 0.3%, which is the meshes' own coarseness.
- Placements, including overrides, were checked against the design segment, and by eye against the thumbnails.

Dead ends, so nobody has to walk them again:

- **Going by node order.** Bodies aren't in the same order in the scene, the design segment and the B-rep files. unc matches them by surface area and centre of mass.
- **Keying overrides by occurrence id.** It works until a component is used twice.
- **Reading text from `FTextNode`.** The text of dimensions and constraints is drawn as shapes. The numbers are in the design segment.

## What isn't known

- the general grammar of `world`: record headers, and most attributes
- what tells a sketch in its component's coordinates from one in the design's
- the browser and change log segments, and configuration tables
- packed layouts other than 6 and 7, if there are any
- drawings (`.f2d`), electronics and manufacturing documents
