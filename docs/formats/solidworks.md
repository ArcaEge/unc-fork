# SolidWorks files: `.SLDPRT`, `.SLDASM`, `.SLDDRW`

This format isn't published. The page says how files from SolidWorks 2015 and after are laid out, as far as unc needs it, and was worked out from files. What was only inferred is marked.

Numbers are little-endian unless a line says otherwise. Lengths are in **metres**, whatever units the document shows.

| Saved by | Container |
| --- | --- |
| 2015 and after | sections of its own, described here |
| 2014 and before | an OLE compound file, starting `d0 cf 11 e0`. unc refuses these with a message that says why |

## Sections

The file begins with four bytes that differ from file to file and `00 00 00 04`. After that it is a run of named sections, each packed by itself. There is no need to follow a directory: each section starts with a marker that can be searched for.

| At | What |
| --- | --- |
| +0 | `14 00 06 00 08 00` |
| +6 | `u32`, not known |
| +10 | `u32` the CRC-32 of the unpacked data, as in a zip. unc doesn't check it |
| +14 | `u32` packed size |
| +18 | `u32` unpacked size |
| +22 | `u32` length of the name |
| +26 | the name, **with the two halves of each byte swapped**, so that `C` (`43`) is written `34` |
| after it | raw Deflate, with no zlib header |

The resemblance to a zip's local header is plain (`14 00`, `06 00` and `08 00` are a version, flags and Deflate there, and sizes follow the CRC in both), but zip readers can't open it.

The file also has short records about its sections with the same marker and name. So a name can turn up more than once. unc takes the largest first, and uses the first that unpacks to exactly the size it gives.

Text inside the binary sections is often `ff fe ff`, a length byte, and that many characters in UTF-16.

### The sections in a file

| Section | What it holds |
| --- | --- |
| `Contents/DisplayLists` | the meshes and their appearances |
| `Contents/Config-0-Partition` | the exact shapes, as Parasolid, with their history. Parts only, as a rule |
| `swXmlContents/KeyWords` | XML: the features, their dimensions, the material |
| `swXmlContents/Features` | XML too. Not used |
| `docProps/ISolidWorksInformation.xml` | title, author, dates, units |
| `docProps/custom.xml` | the custom properties |
| `PreviewPNG` | the thumbnail as a PNG |
| `swXmlContents/COMPINSTANCETREE` | assemblies: XML with the components, the files they are from and where they are |
| `FaceTessellations/Directory`, `FaceTessellations/000-000-001` and on | assemblies: a mesh of each component |
| `Contents/Config-0-MatesList` | assemblies: the mates |

`Config-0` is the first configuration. Others have the same sections with their own number (inferred, unc only reads the first).

Met in every file and not decoded: `Preview`, `Contents/Config-0-ResolvedFeatures`, `Contents/Config-0`, `Contents/Config-0-LWDATA`, `Contents/Config-0-ModelHeader`, `Contents/Config-0-GhostPartition`, `Contents/Definition`, `Contents/CMgr`, `Contents/CMgrHdr2`, `Contents/CnfgObjs`, `Contents/CusProps`, `Contents/OleItems`, `Contents/PMISemanticDataDB`, `Contents/eModelLic`, `Header2`, `ModelStamps`, `ThirdPtyStore/VisualStates`, and `Biography` and `History` in a folder named `_MO_VERSION_` and a number. The names suggest that the full definition of each feature is in `ResolvedFeatures`, which also has small Parasolid transmits in it.

## Meshes

`Contents/DisplayLists` has what SolidWorks draws. It is built of blocks:

| At | What |
| --- | --- |
| +0 | `u32` bytes for each item |
| +4 | `u32` type: 8 for whole numbers, 100 for points |
| +8 | `u32` 2 |
| +12 | `u32` how many items |
| +16 | the items |

A face is three blocks in a row:

1. the lengths of its triangle strips (4 bytes an item, type 8)
2. its corners (12 bytes, type 100), as three floats each
3. a normal for each corner (12 bytes, type 100)

The corner count is the sum of the strip lengths, which is a good test for a real face. Every other triangle in a strip turns the other way. unc finds faces by trying every byte for the first block, so nothing in between has to be understood.

These are the faces of the configuration that was showing when the file was saved.

## Appearances

An appearance is written among the meshes as a UTF-16 path that ends in `.p2m`, then three bytes of red, green and blue.

- Those three bytes are the real colour only for `color.p2m`, the plain colour. For any other they are a tint. The true look is in SolidWorks' own library, so unc has a table of approximate colours by name.
- The **part's own** appearance comes before the first face.
- A **face's** comes *after* the faces it covers. So a face has the first appearance after it, and the part's when none follows. Reading it the other way round paints each group with its neighbour's colour.

## Features and dimensions

`swXmlContents/KeyWords` is XML with a `<Keywords Name="…">` holding elements named `Sketch`, `Extrusion` or `Feature`, each with an `id`, a `Name` and a `Type`. The elements aren't in the order of the tree. **Ascending `id` is.** Folders, planes, lights and the like are in there too, and are left out by type.

A feature's `<Dimension Name="D1">` has its value as SolidWorks shows it, units and all. `<MOD-DIAM>` in it is the diameter sign. What a dimension measures isn't said, so unc goes by how the value is written: `R…` is a radius, `⌀…` a diameter, `…°` an angle.

The material is under `ConfigurationManager`, by name.

What a feature's dialog holds beyond that (which faces, which end condition, which direction) isn't in the XML.

## About the file

`docProps/ISolidWorksInformation.xml` has the title, the authors, when it was created and saved (the saver's local time, spelt out in English), and `SW_UnitsLinear`: 0 millimetres, 1 centimetres, 2 metres, 3 inches, 4 feet, and more that go on as `swLengthUnit_e` in SolidWorks' published API does. `docProps/custom.xml` has the custom properties. One that reads like `"SW-Mass@…"` is a link to a value that SolidWorks works out, not a value.

## Exact shapes and their history

`Contents/Config-0-Partition` holds Parasolid transmits, one after another, each in a frame:

| At | What |
| --- | --- |
| +0 | `u32` how many bytes follow |
| +4 | the GUID `23 1d d5 71 da 81 48 a2 a8 58 98 b2 1b 89 ef 99` |
| +20 | chunks: a `u32` unpacked size, a `u32` packed size, then zlib data |
| the last 8 | zeros |

The chunks of a frame joined together are one transmit. The first frame is the **partition**, with the finished bodies, and the second the **deltas**, with what takes them back step by step. Both are in Parasolid's neutral binary form, with the big end of numbers first. [The Parasolid page](parasolid.md) says how they read, [deltas](parasolid.md#deltas) included.

**Which feature a state belongs to** isn't written beside the state. SolidWorks tags each body with the feature that last changed it, as an attribute whose `UNICODE_VALUES` node spells the feature's name. A state's step is the latest feature its bodies name. A feature that changed no body has no state, and shows the one before.

Which version of Parasolid that is depends on the release of SolidWorks. `SCH_3601228_36001_13006` and `SCH_3701250_37102_13006` have both been met.

Many appearances and names on faces live only in the display lists, and nothing found so far ties a mesh's face to its exact face by number. unc matches them by place.

## Assemblies

An assembly holds no exact shapes for its parts, only a mesh of each, so it can be drawn without the part files. For exact shapes those have to be beside it.

### The components

`swXmlContents/COMPINSTANCETREE`:

| Element | Attributes used |
| --- | --- |
| `swFile` | `id`, `swPath`: a part's file, as an absolute path on the machine it was saved on. Only its last part is of use |
| `swModel` | `id`, `swFileRef`: a model in a file |
| `swReference` | `swName`, `swReferenceNumber`, `swModelRef`, `swTransform`, `swHidden`, `swSuppressed` |

`swTransform` is a 4x4 **for row vectors**: the turn is in the first three rows and the offset in the last row, in metres.

### Their meshes

`FaceTessellations/Directory` has, for each component, its name (`part-1@Assembly`), an id of 8 bytes, and the name of the section its mesh is in (like `000-000-012`), with the id right before that name. In that section the component's faces run from its id to the next component's. They are laid out as in a part.

### Colours

`Contents/DisplayLists` of an assembly lists the appearances each component is shown with after the component's name. One that was set in the assembly comes first. Which faces they are on isn't in the assembly. unc takes that from the part's own file when it is there, as long as both have the same number of faces, and otherwise uses the first for all of it.

### Mates

`Contents/Config-0-MatesList` has each mate as:

1. its name, the type and a number: `Concentric3`, `Coincident12`, `Distance1`, `Lock2`
2. the names of the two components (`part-1@Assembly`)
3. for each side, the component's placement: nine doubles of rotation, three of offset, and 1.0
4. the mated geometry in the **assembly's** coordinates, in metres: a point, a direction, and for a cylinder its radius

The type is only known from the name, so a renamed mate is passed over. So are types other than those four.

Mates aren't joints. unc works out one joint for each pair of components:

| Mates between two components | Joint |
| --- | --- |
| a lock, or two concentric ones on different axes | fastened |
| one concentric | cylindrical |
| the same, and a plane across the axis | revolute |
| the same, and a plane along the axis | slider |
| one plane | planar |
| two planes | slider |
| three planes | fastened |

Which component is fixed in place wasn't found in the file. unc holds the first one still, which is what SolidWorks does unless told otherwise.

## Drawings

A `.SLDDRW` uses the same sections. unc shows only its `PreviewPNG`.

## Which way is up

SolidWorks itself draws with Y up, and its coordinates are used as they are. unc starts these files with Z up, by choice, since most parts are printed or stood that way. Nothing in the file is behind that.

## How this was worked out

- The section names are readable once their halves are swapped, and Deflate data says by itself whether it was cut in the right place.
- The blocks of the display lists show in any part with a few flat faces: a small count, that many small numbers, and then floats that make sense in metres.
- The GUID in `Partition` is followed by zlib headers (`78 01`), and what comes out starts `PS` and names itself as a transmit.
- The finished bodies in the partition are checked against the mesh in the display lists by volume and centre.

## What isn't known

- the layout of `ResolvedFeatures`, and so what a feature was made from
- which component is fixed
- mates other than the four, their limits, and gear or belt mates
- the true colours of library appearances
- which exact face a mesh's face is, other than by place
- the `u32` right after a section's marker, and the four bytes the file starts with
- configurations other than the first
- everything about files from 2014 and before
