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
| `…/MetaStream.dat` | beside each `BulkStream.dat`: the names and GUIDs of the segment's types, such as the kinds of feature. Not decoded |
| `FusionBrowserSegmentType1/`, `FusionACTSegmentType1/` or `ACT1/` | the browser tree and the change log's segment. Not decoded |
| `Breps.BlobParts/BREP.<guid>.smb` and `.smbh` | [the exact shapes](fusion-brep.md) |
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

`world` is a serialized scene graph. Only as much of it is read as it takes to find the meshes, so this isn't a full grammar of it. Strings are a `u32` count of characters, then UTF-16. The labels below are such strings. An offset after a label counts from its last byte, and one before it from its length, unless a line says otherwise.

### Labels

A label is written **before** the mesh it describes, or **after** the group it closes.

| Label | Says |
| --- | --- |
| `Face`, `Edge` | the next mesh is a face or an edge of a body |
| `SketchCurve` | the next is a sketch curve |
| `ProfileFace`, `ProfileEdge` | the filling and the outline of a closed sketch profile. A curve that bounds a profile is drawn only as a `ProfileEdge`. That is how most arcs and circles come |
| `SketchConstraint`, `SketchDimension` | glyphs, not drawn by unc |
| `OriginPlane`, `OriginAxis`, `OriginPoint` | the origin's own geometry |
| `WorkGeometryClientType` | a mesh of construction geometry |
| `FTextNode` | text |
| `Body`, `Sketch3D` | closes a group: the faces and edges since the last close are this body's, the curves are this sketch's |
| `Component` | closes a component's world, see below |
| `Instance` | an occurrence: places the component's world just closed |
| `SingleNodeWorld` | opens a component's world |

A mesh with no label before it isn't part of a body. Joint origins draw a small disc that way, and so do constraint glyphs. Counting such a disc as a face gave bodies a stray circle.

### Components and occurrences

A component's content is drawn in its own coordinates, between `SingleNodeWorld` and `Component`. The `Instance` that follows places it in the world around it. Worlds nest as assemblies do. What is outside every world belongs to the root component.

A `Component` label closes a world only when an `Instance` follows it before the next world or component label. The others name something else.

| What | Where |
| --- | --- |
| the component's id | `u32`, **big-endian**, 13 bytes before the `Component` label |
| the occurrence's id | the same, before `Instance` |
| the occurrence's placement | the `TransformAttribute` within 300 bytes before `Instance` |

`TransformAttribute` is followed, 5 bytes on, by a 4x4 of floats, column by column.

**A component placed more than once is written out once.** Each node has an id, a string of sixteen hex digits, within 120 bytes of `SingleNodeWorld`. The world of a later placement has the first one's node id and then `WorldSerializerEndMark` instead of content. Its content has to be copied from the first, including any worlds nested in it.

### Sketches

The last `TransformAttribute` before a `Sketch3D` is the sketch's plane, and the curves are in the sketch's own 2D coordinates.

Most sketches are placed in their component's coordinates, as bodies always are. Some are already in the design's. Nothing found so far in the file says which, so unc tries both and keeps the one that puts more of the sketch's points beside the component's bodies. This is a guess that can go wrong for a sketch far from every body.

### Hidden things

`VisibilityAttribute` comes before an occurrence's or a body's label when its light bulb was ever switched. The `u32` after it is a mask of where it is shown, and zero means hidden. Two exceptions:

- the mask on an occurrence of a linked design is always zero, and says nothing
- a hidden body usually has no mesh in the scene at all. It is known from the design segment, and drawn from its exact shape

### Appearances

`FProteinEffectAttribute` comes before a `Face` or `Body`, with the appearance's id as a string 5 bytes on. A face's own wins over its body's.

`FPrioritizedProteinAttribute`, before a body's faces, has the look of the body's physical material in the same way. It counts when neither the face nor the body has an appearance.

An id is a GUID in capitals with `_Post2015` after it. Fusion adds that ending again each time the design is converted, so an id can have well over a hundred. A reader that limits the length of a string must allow for it, or those bodies lose their colour.

### Overrides

A joint or a drag moves an occurrence, and an appearance or a light bulb can be set on an occurrence inside another. Then the scene keeps the original and adds an override, after all the content:

| Label | What follows |
| --- | --- |
| `OverrideTransformAttribute` | 5 bytes on, a 4x4 of floats: where the occurrence is **in the whole design**, not in the component around it |
| `FOverrideProteinEffectAttribute` | 5 bytes on, an appearance's id |
| `OverrideVisibilityAttribute` | a `u32` mask |

Each is followed within 400 bytes by `PersistentPassiveNodePath`: a node id, a `u32` count, then that many 12-byte steps with a **big-endian** id in the last 4 bytes of each. The steps go from the outside in: the root component, an occurrence in it, that occurrence's component, an occurrence in that, and so on.

The path is what tells copies apart. An occurrence's own id isn't enough, since every copy of the component it is in shares it. Going by the id alone moves the part in all copies, or in the wrong one. A path that ends on a component names something in that component's own content, not an occurrence.

### Construction planes

A plane is drawn as a triangle mesh and an outline after `WorkGeometryClientType`. Then comes a text node labelled `ConstructionPlaneName`, with the plane's name as the next string within 240 bytes. `OriginPlaneName`, `OriginAxisName` and `OriginPointName` label the origin's in the same way, and unc drops those.

## Mesh records

### `OgsSimpleMesh`

Offsets are from the end of that label.

| At | What |
| --- | --- |
| +24 | `u32` primitive type, as Direct3D numbers them: 2 line list, 3 line strip, 4 triangle list, 5 triangle strip |
| +31 | the string `VertexFormat`, then the format's id as a string |

The first time an id appears, the format is written out right after it: a `u32` count, then 24 bytes for each element. Those start with three `u32`: the element's type, its semantic and its offset in floats. The type is the number of floats less one, so a vertex is as many floats as the largest offset + type + 1. Semantic 1 is the normal.

A later mesh with the same format has the id alone. The two are told apart by the `u32` 4 bytes past the id: it is the first element's type, and zero where nothing is written out. So every mesh has to be read this far, wanted or not, or a later one can't be.

Then, from the end of the format, or of the id where there is none:

| At | What |
| --- | --- |
| +8 | `u32` where the vertices start in `stream_mesh_000`, in bytes |
| +12 | `u32` how many bytes of them |
| +16 | one byte, 1 when there are indices |

With indices, the string `AIndexBuffer` follows, then an id string, and after that the byte offset of the indices (5 bytes on) and their size in bytes (9 bytes on). They are `u32`. A triangle strip's winding alternates, as usual.

### Packed meshes (late 2026 and after)

Newer versions give a face or an edge no mesh node of its own. Its record holds the mesh, 49 bytes after the end of the `Face`, `Edge` or `ProfileEdge` label, as seven `u32`:

1. the layout: 6 is points with normals, as a line strip; 7 is points with normals and texture coordinates, as indexed triangles
2. zero
3. where it starts in `Fusion_mesh_000`, in bytes
4. how many position values
5. how many normal values, the same as the positions
6. how many texture values
7. how many indices

Each point is whole: its position, its normal and its texture coordinates, all floats. The indices, `u32`, follow the last point. A file can have both kinds of mesh, with sketches still in `OgsSimpleMesh`, so a reader tries the packed record and falls back.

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
- `MetaStream.dat`, the browser and change log segments, and configuration tables
- packed layouts other than 6 and 7, if there are any
- drawings (`.f2d`), electronics and manufacturing documents
