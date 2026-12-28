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

To find them, try every byte for the marker. A place is a section only if the name's length is 1 to 256, all of the name is printable ASCII once swapped, the unpacked size isn't zero and the packed data ends inside the file. Go on from the next byte, not from the section's end.

The name `PreviewPNG`, made into bytes, reads `05 27 56 67 96 56 77 05 e4 74`.

The resemblance to a zip's local header is plain (`14 00`, `06 00` and `08 00` are a version, flags and Deflate there, and sizes follow the CRC in both), but zip readers can't open it.

The file also has short records about its sections with the same marker and name. So a name can turn up more than once. Sort those with one name by packed size, the largest first, and use the first that unpacks to exactly the size it gives.

**Text** inside the binary sections is mostly written as `ff fe ff`, one byte with the number of characters, and that many in UTF-16. This page calls that a *marked string*. They are found by looking for the three bytes.

### The sections in a file

| Section | What it holds |
| --- | --- |
| `Contents/DisplayLists` | the meshes and their appearances |
| `Contents/Config-0-Partition` | the exact shapes, as Parasolid, with their history. Parts only, as a rule |
| `swXmlContents/KeyWords` | XML: the features, their dimensions, the material |
| `Contents/Config-0-ResolvedFeatures` | every feature in full. Only the sketches' curves are read |
| `swXmlContents/Features` | XML too. Not used |
| `docProps/ISolidWorksInformation.xml` | title, author, dates, units |
| `docProps/custom.xml` | the custom properties |
| `PreviewPNG` | the thumbnail as a PNG |
| `swXmlContents/COMPINSTANCETREE` | assemblies: XML with the components, the files they are from and where they are |
| `FaceTessellations/Directory`, `FaceTessellations/000-000-001` and on | assemblies: a mesh of each component |
| `Contents/Config-0-MatesList` | assemblies: the mates |

`Config-0` is the first configuration. Others have the same sections with their own number (inferred, unc only reads the first).

Met in every file and not decoded: `Preview`, `Contents/Config-0`, `Contents/Config-0-LWDATA`, `Contents/Config-0-ModelHeader`, `Contents/Config-0-GhostPartition`, `Contents/Definition`, `Contents/CMgr`, `Contents/CMgrHdr2`, `Contents/CnfgObjs`, `Contents/CusProps`, `Contents/OleItems`, `Contents/PMISemanticDataDB`, `Contents/eModelLic`, `Header2`, `ModelStamps`, `ThirdPtyStore/VisualStates`, and `Biography` and `History` in a folder named `_MO_VERSION_` and a number.

## Meshes

`Contents/DisplayLists` has what SolidWorks draws. It is built of blocks:

| At | Type | What |
| --- | --- | --- |
| +0 | `u32` | bytes for each item |
| +4 | `u32` | type: 8 for whole numbers, 100 for points |
| +8 | `u32` | 2 |
| +12 | `u32` | how many items |
| +16 | | the items |

A face is three blocks, each starting where the last one ends:

1. the lengths of its triangle strips, a `u32` each (4 bytes an item, type 8)
2. its corners (12 bytes an item, type 100), three floats each
3. a normal for each corner (12 bytes an item, type 100)

The number of corners is the sum of the strip lengths, and so is the number of normals. That is a good test for a real face. A face of one strip with four corners starts

```
04 00 00 00  08 00 00 00  02 00 00 00  01 00 00 00   04 00 00 00
0c 00 00 00  64 00 00 00  02 00 00 00  04 00 00 00   (48 bytes of corners)
0c 00 00 00  64 00 00 00  02 00 00 00  04 00 00 00   (48 bytes of normals)
```

unc finds faces by trying every byte for the first block, so nothing in between has to be understood. After a face it goes on from its end.

The strips share out the corners in order. In a strip, triangle *k* is corners *k*, *k*+1, *k*+2, and for odd *k* it is *k*+1, *k*, *k*+2.

These are the faces of the configuration that was showing when the file was saved.

## Appearances

An appearance is written among the meshes as a UTF-16 path that ends in `.p2m`, then three bytes of red, green and blue. Look for `.p2m` in UTF-16 (`2e 00 70 00 32 00 6d 00`) and go back over printable characters to the start of the path. Its name is the last part of the path without the ending.

- Those three bytes are the real colour only for `color.p2m`, the plain colour. For any other they are a tint. The true look is in SolidWorks' own library, so unc has a table of approximate colours by words in the name: gold, brass, steel, rubber, glass, red and so on. A name that has none of them is passed over.
- The **part's own** appearance comes before the first face.
- A **face's** comes *after* the faces it covers. So a face has the first appearance after it, and the part's when none follows. Reading it the other way round paints each group with its neighbour's colour.

## Features and dimensions

`swXmlContents/KeyWords` is XML:

```xml
<Keywords Name="Bracket">
  <Sketch id="12" Name="Sketch1"><Dimension Name="D1">40mm</Dimension></Sketch>
  <Extrusion id="20" Name="Boss-Extrude1"><Dimension Name="D1">8mm</Dimension></Extrusion>
  <Feature id="31" Name="Fillet1" Type="Fillet"><Dimension Name="D1">R3mm</Dimension></Feature>
</Keywords>
```

(That is made up, to show the shape of it.) The elements `Sketch`, `Extrusion` and `Feature` each have an `id`, a `Name` and mostly a `Type`. They aren't in the order of the tree. **Ascending `id` is.**

Folders, planes, lights and the like are in there too. unc leaves out any whose type or name is one of: Annotations, Surface Bodies, Solid Bodies, SOLIDWORKS Materials, Ambient, Directional, Spot, Point, Equations, Notes, Exploded Views, Markups, Sensors, Favorites, History, Selection Sets, Lights and Cameras, Design Binder, Comments, Origin, Plane, PLANE, Live Section Planes, Mates, ConfigurationManager.

A feature's `<Dimension Name="D1">` has its value as SolidWorks shows it, units and all. `<MOD-DIAM>` in it (escaped as `&lt;MOD-DIAM&gt;`) is the diameter sign. What a dimension measures isn't said, so unc goes by how the value is written: `R…` is a radius, `⌀…` a diameter, `…°` an angle.

The material is the `Material` of the element with the type `ConfigurationManager`. `Material <not specified>` means that there is none.

What a feature's dialog holds beyond that (which faces, which end condition, which direction) isn't in the XML.

## Sketches

`Contents/Config-0-ResolvedFeatures` is one long MFC archive (`CArchive`) with every feature in it, objects inside objects, with no lengths to skip by. To walk it, every class would have to be known. The sketches can be picked out without that. Numbers are little-endian and lengths in metres.

**Where a feature starts.** Its name is a marked string (see above), and the `u32` 8 bytes after the end of the name is its `id` in `KeyWords`. Look for marked strings whose text and id are both those of an element there. Take all elements with a name, folders and planes too, but not the `Configuration`, whose id is 0: its name turns up inside other features. A feature goes on to where the next one starts.

**The records of a sketch.** In a sketch come first its points, then its curves, each a record with the same start:

| At | Type | What |
| --- | --- | --- |
| +0 | | `ff ff`, `u16` 0x1f or 7, a byte |
| +5 | `i32` | -1, then two `u16` |
| +13 | `f32` | -1 |
| +17 | | a `u32` and four `u16`, not needed |
| +29 | `u16` | 1 for a curve that bounds the profile, else 0 |
| +31 | `f32` | -1 |
| +35 | `u16` | 0. Anything else is an object, written here: what the point or curve was projected from. All that follows is moved on by its length, which isn't given |
| +37 | `u16` | flags: 1 for a helper that SolidWorks doesn't show, 8 for construction |
| +39 | | 9 bytes |
| +48 | `f64` | 1 |
| +56 | | 8 zeros, from version 11000 (SolidWorks 2018) on. Not there before that |
| +64 | | the point or curve |

The `u32` **14 bytes before the first record** is the number of points. That many records are points, and the rest are curves. Curves name points by their number, from 0. A point projected from outside has a number too, even where its place can't be read. Between records are ten bytes and lists of what refers to what, so the next record is found by searching for its start. After an object at +35, search for the `f64` 1.

**A point** is a `u16` of flags, then x and y as `f64`, and z too unless flag 0x10 is set. A sketch that isn't a 3D sketch has z 0.

**A curve**, from the start of its own data:

| At | Type | What |
| --- | --- | --- |
| +0 | `u16`, `u16` | the points at its start and end |
| +4 | `u32` | |
| +8 | `f64` | -1 |
| +16 | | what kind it is, and the rest of it: |

- **line**: `u16` 0
- **arc**: `i32` 1 when it goes anticlockwise from start to end, -1 when clockwise. `u16` the point at its centre. Four `i32` of -2. A whole circle has the same point as start and end
- **ellipse**, or part of one: `i32` 1 or -1 as for an arc, `u16` its centre, four `u16` for the ends of its axes in order round it
- **parabola**: `u32` its focus, `u32` its vertex, two `i32` of -2
- **spline**: `u32` 2, `u16` its degree plus one, an object header, `u16` how many points it goes through, and 12 bytes for each: a `u16` with its top bit set, the `u16` number of the point, `i32` -1, `u32` 0. Then, 86 bytes on, a `u32` count and that many `f64` knots, and a `u32` count and that many poles, each x, y and z as `f64`

A **slot** has a record too, among the curves, but isn't one. Where a curve's data would be, it has six references of 12 bytes (two `u16`, `i32` -1, `u32` 0) to the two lines and two arcs round it and their centres. Those lines and arcs have records of their own.

**The plane** comes some way after the last curve, as a frame: a byte that is 1 when it is turned and 0 when it isn't, nine `f64` of rotation by rows if it is, three `f64` of offset, and `f64` 1. After the frame come either

- three zeros, or
- `00 01 00`, a second frame, which is the face that the sketch was drawn on, and one zero

and then a `u32` of 2 to 4 and four bytes that are `ff` but for the lowest bits. Take the first place after the last curve that reads so in full, as a frame that isn't turned is too little to go by alone. With the rotation *R* and the offset *t*, the point *s* of the sketch is in the part at

```
p = R (s - t)
```

A sketch that several features use is in `KeyWords` again for each of them, as `Sketch1<2>` and so on. Its curves are only written once, under the first.

unc draws no curve that doesn't add up: an arc's ends must be equally far from its centre, an ellipse's and a parabola's on the curve, and a spline must go through its points. What fails is counted and the count is shown with the sketch. Construction, helpers and projected edges are left out.

What is less certain:

- the shorter record from before SolidWorks 2018 and splines are from cadmpeg's notes (see the end of this page), and were only tried on made-up data
- some splines are said to have their poles in other coordinates, with a Parasolid transmit of the curve after them. They fail the check above
- an arc in a 3D sketch doesn't say which way it is turned, so it isn't drawn
- text and style splines (kind `0x40`) have records like a curve's. They are counted as not read

## About the file

`docProps/ISolidWorksInformation.xml` and `docProps/custom.xml` both hold properties as Office files do: `<property name="…" pid="2" …><vt:lpwstr>value</vt:lpwstr></property>`.

In the first are `SW-Title`, `SW-Author`, `SW-Created Date`, `SW-Last Saved Date`, `SW-Last Saved By`, `SW-Configuration Name`, `SW-Comments`, `SW-Keywords` and `SW_UnitsLinear`. The dates are the saver's local time spelt out in English, such as "Thursday, November 12, 2026 12:33:18 AM". The units are 0 millimetres, 1 centimetres, 2 metres, 3 inches, 4 feet, and more that go on as `swLengthUnit_e` in SolidWorks' published API does.

The second has the custom properties. One that reads like `"SW-Mass@…"` is a link to a value that SolidWorks works out, not a value.

`PreviewPNG` is a whole PNG file.

## Exact shapes and their history

`Contents/Config-0-Partition` holds Parasolid transmits, one after another from its first byte, each in a frame:

| At | Type | What |
| --- | --- | --- |
| +0 | `u32` | how many bytes follow this number |
| +4 | 16 bytes | `23 1d d5 71 da 81 48 a2 a8 58 98 b2 1b 89 ef 99` |
| +20 | | chunks, up to 8 bytes before the end |
| the last 8 | | zeros |

A chunk is a `u32` unpacked size, a `u32` packed size, and that many bytes with a zlib header (`78 01`). The chunks of a frame joined together are one transmit, starting `PS`. The next frame starts at this one's +4 plus its size.

The first frame is the **partition**, with the finished bodies, and the second the **deltas**, with what takes them back step by step. There can be no second. Both are in Parasolid's neutral binary form, with the big end of numbers first, and a schema in three parts. [The Parasolid page](parasolid.md) says how they read, [deltas](parasolid.md#deltas) included.

**Which feature a state belongs to** isn't written beside the state. SolidWorks tags each body with the feature that last changed it, as an attribute whose `UNICODE_VALUES` node spells the feature's name. So:

1. for each state, take the text of every `UNICODE_VALUES` node with fewer than 200 characters
2. look each up among the features' names, in the order of the tree. The highest place is the state's step
3. to show the part after its first *n* features, take the last state with the highest step under *n*. A feature that changed no body has no state of its own, and shows the one before

Which version of Parasolid that is depends on the release of SolidWorks. `SCH_3601228_36001_13006` and `SCH_3701250_37102_13006` have both been met.

Many appearances and names on faces live only in the display lists, and nothing found so far ties a mesh's face to its exact face by number. unc matches them by place.

## Assemblies

An assembly holds no exact shapes for its parts, only a mesh of each, so it can be drawn without the part files. For exact shapes those have to be beside it.

### The components

`swXmlContents/COMPINSTANCETREE`:

| Element | Attributes used |
| --- | --- |
| `swFile` | `id`, `swPath`: a part's file, as an absolute path on the machine it was saved on. Only its last part is of use |
| `swModel` | `id`, `swFileRef`: a model in a file. An assembly's holds an `swReference` for each component in it |
| `swReference` | `swName`, `swReferenceNumber`, `swModelRef`, `swTransform`, `swHidden`, `swSuppressed` |
| `swConfiguration` | `swModelRef`: the model of the whole assembly in that configuration. `swMostRecentConfiguration`: `YES` for the one it was saved showing |

Start at the model of the configuration it was saved showing, which is the one that the meshes are of. The other configurations have models of their own, with the same components placed otherwise. A component whose model has components in it is a sub-assembly. Every model is written once, however often it is used, so go down into it each time.

`swTransform` is a 4x4 **for row vectors**: the turn is in the first three rows and the offset in the last row, in metres. It is the place in the assembly that the component is directly in, so for one in a sub-assembly multiply by that one's, and so on up.

A component's full name is `swName`, a hyphen and `swReferenceNumber`: `part-1`. Elsewhere in the file it is followed by `@` and the assembly's name, and one in a sub-assembly has those above it before it: `sub-1@whole/part-2@sub`. The names there that aren't in the XML are of features made in an assembly, like a hole through several parts. unc passes those over. `swHidden` and `swSuppressed` are `YES` or `NO`. A suppressed one isn't drawn or read. Follow `swModelRef` to a model and its `swFileRef` to a file to find which part it is.

So with the sixteen numbers of `swTransform` as `m[0]` to `m[15]`, a point goes to x' = m[0] x + m[4] y + m[8] z + m[12], and the same for y' from m[1] and z' from m[2].

### Their meshes

`FaceTessellations/Directory` says which section has each component's mesh. After 16 bytes, it has a record for each component:

| What | With a mesh of its own | With another's |
| --- | --- | --- |
| marked string | its name, with an `@` | the same |
| `u32` | not known | the same |
| 8 bytes | 0 | 0 |
| 8 bytes | 0 | **the id of the component whose mesh it has** |
| 8 bytes | its own id | its own id |
| marked string | the section, like `000-000-012` | empty: `ff fe ff 00` |
| `i32` | which of the section's meshes it is, from 0 | -1 |
| `u32`, then 12 bytes for each | not known | the same |
| `u32`, but not after the last | the number of the next component, counted from 1 | the same |

Components that are the same part have one mesh between them. The first has it, and each of the others gives the first one's id. An id of its own that such a component has is nowhere else in the file.

In the section `FaceTessellations/000-000-012`, find the 8 bytes of the id. The component's faces are from there to the first place after it that is another component's id, or to the end. They are laid out as in a part, in the part's own coordinates, so each component with that mesh puts it where its own `swTransform` says.

unc doesn't count on the sizes in that record. The id is the 8 bytes right before the `ff fe ff` of a section's name, and the component is the last marked string before it with an `@` in it. For a component with no section's name, it tries every byte up to the next component's name for an id that is known.

### Colours

`Contents/DisplayLists` of an assembly has each component's name as a marked string, and after it, up to the next string with an `@`, the appearances it is shown with. One that was set in the assembly comes first. Which faces they are on isn't in the assembly. unc takes that from the part's own file when it is there:

- if the assembly lists an appearance that the part's file doesn't have, it was set in the assembly, and covers the whole component
- otherwise, if both have the same number of faces, face by face from the part's file
- otherwise the first one listed, for all of it

A component that has another's mesh is listed by name with no appearances. It then looks like the one whose mesh it has (inferred: in the file this was found in, all of them did). If it does list some, unc goes by those.

### Mates

`Contents/Config-0-MatesList` has each mate as:

1. its name as a marked string, the type and a number: `Concentric3`, `Coincident12`, `Distance1`, `Lock2`
2. the names of the two components as marked strings (`part-1@Assembly`)
3. for each side, the component's placement, right after its name: eight bytes, then a byte that is 1 when the component is turned and 0 when it isn't, then
   - turned: thirteen doubles, nine of rotation, three of offset, and 1.0
   - not turned: only the last four, the offset and 1.0
4. the mated geometry in the **assembly's** coordinates, in metres, as doubles: a point, a direction of length 1, and for a cylinder its radius

There are other bytes between these, and where they stand varies. unc finds them so, in the bytes from one mate's name to the next one's:

- the components are the first two different names with an `@`
- a **placement** is found by trying every byte: three rows of length 1 (to 1e-9), the first square to the others, an offset under 1000, and exactly 1. The rows are the rows of the component's `swTransform`
- a **short placement**, of a component that isn't turned, has too little in it to be searched for. It is read where it should be, nine bytes past the end of the name of either component, if the byte before it is 0, the offset is under 1000 and 1.0 follows. Without these a mate between components that aren't turned is lost, or gets some later point and direction
- the **geometry** is the first place after the first placement, and not inside another, with a point under 1000 and a direction of length 1 to within 1e-9
- the double after the direction is the radius, if it is under 100 and over 0. Take 1e-9 for 0: other data there can read as a double as small as 1e-133

A lock has no geometry.

The type is only known from the name, so a renamed mate is passed over. So are types other than those four.

Mates aren't joints. unc works out one joint for each pair of components:

First gather, for the pair, the different **axes** and **planes**. Each concentric mate gives an axis, unless it is the same line as one there is (to 1e-5 m). Each coincident or distance mate gives a plane, unless it is parallel to one there is. Then:

| Axes | Planes | Joint |
| --- | --- | --- |
| any | any, and there is a lock | fastened |
| two or more | any | fastened |
| one | none | cylindrical |
| one | square to the axis | revolute |
| one | one along the axis | slider |
| one | more than one of those along it, or both kinds, or any other angle | fastened |
| none | one | planar |
| none | two | slider, along where they meet |
| none | three or more | fastened |

The joint's axis is the mate's axis or the plane's normal.

Which component is fixed in place wasn't found in the file. unc holds the first one still, which is what SolidWorks does unless told otherwise.

## Drawings

A `.SLDDRW` uses the same sections. unc shows only its `PreviewPNG`.

## Which way is up

SolidWorks itself draws with Y up, and its coordinates are used as they are. unc starts these files with Z up, by choice, since most parts are printed or stood that way. Nothing in the file is behind that.

## How this was worked out

- The section names are readable once their halves are swapped, and Deflate data says by itself whether it was cut in the right place.
- The blocks of the display lists show in any part with a few flat faces: a small count, that many small numbers, and then floats that make sense in metres.
- The GUID in `Partition` is followed by zlib headers (`78 01`), and what comes out starts `PS` and names itself as a transmit.
- The layout of a sketch's records was first read in the format notes of [cadmpeg](https://github.com/cadmpeg/cadmpeg) (`docs/formats/sldprt.md`, CC BY 4.0), and then checked on parts from SolidWorks 2018 to 2026: every curve joins up with the next, and the outline of an extrusion lies on the faces that it made. The plane was picked out of the frames that follow the curves in the same way.
- The finished bodies in the partition are checked against the mesh in the display lists by volume and centre.

## What isn't known

- the layout of `ResolvedFeatures` outside the sketches, and so what a feature was made from
- a sketch's relations and dimensions, other than the values in `KeyWords`
- which component is fixed
- mates other than the four, their limits, and gear or belt mates
- the true colours of library appearances
- which exact face a mesh's face is, other than by place
- the `u32` right after a section's marker, and the four bytes the file starts with
- what stands between the blocks of the display lists, and between the parts of a mate
- configurations other than the first
- everything about files from 2014 and before
