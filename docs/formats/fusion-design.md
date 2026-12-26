# Fusion's design segment

`FusionDesignSegmentType1/BulkStream.dat` (or `Design1/BulkStream.dat`) in the design's [`[Active]` folder](fusion.md#f3d) holds what the design is made of. It is where names, structure, the timeline, parameters and measurements come from. Its layout isn't published. As on the [page before](fusion.md), what is stated plainly held in every file tried, and guesses are called that.

Numbers are little-endian. Lengths are in centimetres, angles in radians, density in kg/m³.

## Records

The segment is one long run of records. Each starts the same way:

| At | What |
| --- | --- |
| +0 | `03 00 00 00` |
| +4 | three ASCII digits: the record's class |
| +7 | `u64` the record's id |

There is no length, so a record ends where the next one starts. `03 00 00 00` and three digits can also turn up by chance in the middle of a record.

**The class numbers differ from file to file.** In one older layout a component is 457, an occurrence 478, a component's list of bodies 471 and its list of sketches 393. Other files number the same classes in their own way. `MetaStream.dat` may say how, but isn't decoded. So a class is found by what its records do: the component class is the one whose records have the ids that `ComponentsRoot` lists, and the occurrence class is the one that names the most components.

A class can also have records of several layouts, since a record keeps the format version it was last saved with.

### Strings and lists

Strings are a `u32` length, then ASCII or UTF-16. In UTF-16 the length counts characters.

A list of ids is a `u32` count, then 11 bytes for each: a 1, the `u64` id and two zero bytes. Nearly every list in the segment is laid out so. Two others appear: 15 bytes for each in a path, and 26 where a path is repeated.

Ids are handed out in turn, so a larger id was made later. Much of what follows leans on that.

## Components and occurrences

`ComponentsRoot` is an ASCII string that is written twice. Right after the second comes the list of component ids in the order they were made, the root first. An unnamed component is called "Component" and its place in that list, the root being 0. Fusion's own number isn't stored, so it can differ where components were deleted.

`rootInstance` marks the root's occurrence, whose id is 12 bytes before the string.

### A component's record

| What | Where |
| --- | --- |
| its name | in the older layout 612 bytes in. In others, the string after the second lower-case GUID in the record. There is none if it was never named |
| its B-rep file | the string `BREP.…` within 2400 bytes, or the id, after a 1, of the record that has it |
| the occurrences in it | a list somewhere past the name, usually within 2000 bytes. With hundreds of occurrences, near the start of one of the next four records |
| its bodies | a list after that. In the older layout, in the record with class 471, 30 bytes in |
| its sketches | in the older layout, in the record with class 393, 78 bytes in. Not found in others |

Several lists of occurrences can follow one another. The first is what is there now, and the later ones are what single steps made.

The root's name isn't in its record. It is the first ordinary string after `arrangementsContainer`.

### An occurrence's record

| At | What |
| --- | --- |
| +7 | its id |
| +20, +24 | a 1 each |
| +25 | its component's id |
| +209 | its placement: sixteen doubles, **row by row**, in the component it sits in |

The placement is missing when the occurrence was never moved. Newer versions keep it at some other place in the record. unc finds it there as the last run of sixteen doubles that make a rigid matrix, ending in 0, 0, 0, 1.

An occurrence of a linked design has the GUID of its reference (see [Linked designs](fusion.md#linked-designs)) in its record, and its placement 136 bytes before the GUID's text.

### Where things have been moved to

The placement in the occurrence's record is where it was put in. What a joint or a drag did after that is kept elsewhere, in two ways:

- **A record of places** lists all the places one occurrence has had, in the whole design, oldest first. Eleven bytes before the first is the id of a second record, which names a third, which names the occurrence.
- **A record with a path** says where one thing is now.

### Records with a path

These say something about one thing by the path to it: its component and every occurrence it is in.

| At | What |
| --- | --- |
| +19 | 1 |
| +20 | `u32` how many ids |
| +24 | the ids, each after a 1. One entry is 15 bytes, or 64 for an id inside a linked design, which adds a 1, that design's number and a GUID |

The ids are in no set order. After the path comes one of these. They are told apart by class, since a zero and a 1 can start two of them:

- **a place**: sixteen doubles 2 bytes on, or a zero, a 1 and no matrix for "exactly where the design is". Then the ids again, 26 bytes each, and an appearance's id if it has one there
- **an appearance** alone, 30 bytes on
- **whether it is shown**: a zero, a byte that is 1 when it is shown, and a list of ids: the occurrences in order, outermost first. The list can be empty, with a 3 after its count, and then what the record is about goes by the path alone

**Not every such record still counts.** When something is moved into another component, the record for its old path stays behind. One record (a count 21 bytes in, a list 25 bytes in) lists those in force. Using all of them puts parts back where they once were. A listed record may have no path left, and is then about nothing.

A path that goes on into a linked design is how an assembly moves, hides or paints one part of a design it links to without changing that design.

## Bodies

`BodiesRoot`, like `ComponentsRoot`, is written twice, and the list of bodies comes right after the second. A design with no body may lack it.

### A body's record

It is recognised by a string made of `0_` or `1_` and its own id. Offsets are from 4 bytes past the end of that string.

| At | What |
| --- | --- |
| +0 | double, surface area |
| +16, +24, +32 | centre of mass, in the component's coordinates |
| +48, +56, +64 | moments of volume Ixx, Iyy, Izz about the component's origin, in cm⁵ |
| +72, +80, +88 | products of inertia for xy, xz and yz, with the usual minus sign |
| +172 | volume |

These are what Fusion shows under Properties. They agree with the meshes to within 0.3%. The moments are of volume, so they need the density, and the parallel-axis theorem to be about the centre of mass.

A GUID follows. The `u32` 16 bytes past it is the number in the body's name, as in "Body3". Fusion counts for each component, and a body keeps its number when it moves to another one. A body that was renamed has its name too, ending 28 bytes before its appearance's id.

**An area of zero** means that a later step used the body up, as the tool of a combine for example. Fusion lists it nowhere.

Then come its materials, each an id, the library's id, four bytes and a name:

1. one for each face with an appearance of its own
2. one for the physical material, named like `PrismMaterial-018`
3. one for the body's appearance, named like `Prism-256`. It repeats the material's when the body was given none

### Light bulbs

A separate record says whether a body is shown. It has a GUID as a string, and right after that a byte that is 1 when it is hidden, a byte that is 1 when it is shown, a 1, and the body's id. Either of the two can hide it. Older files may have no such record.

### Which shape is whose

The record that names a B-rep file lists its bodies as pairs, one every 16 bytes: the number the B-rep file knows the body by, and the body's id. In newer versions the count is 21 bytes in and the first body 25. In the older layout the first body is 44 bytes in, with its number 8 bytes before.

Three things to watch for:

- the first file a component's record names can be one that a step took a body from. The right one is the one that has the component's bodies
- a design can keep the same bodies twice, in a `.smbh` with the history and a `.smb` without. The component names the first, and only the second has the list of bodies. They are in the same order
- a B-rep file still holds bodies that are gone from the component. Only those the component lists count

Hidden bodies have no mesh in the scene, but their exact shapes are in the B-rep files like any other's.

## The timeline

### A step

There is a name in a step's record, and what is around it gives the rest:

| Where | What |
| --- | --- |
| before the name | `i32` the step's own number, which is also the [state](fusion-brep.md#the-history) it left in the modelling history |
| the name | a string |
| after it | `u32` a number, 12 to 18 zero bytes, a 1 |

Counting from just after that 1:

| At | What |
| --- | --- |
| +0 | `u32` what the step made. For a sketch it is an id just past the sketch's own |
| +11 | `i32` the number of the step before it |
| +15 | the format version it was saved with |
| +27 | the version again, mostly the same |
| +31 | 1 |

Some steps (a combine or a joint, for example) have ten more bytes, a 1 and a `u32` among them, before the number of the step before. All that follows is then ten bytes further on.

Sketches and construction geometry have −1 for both numbers.

The versions met so far run from `0xa5` to `0x108`: `0xa5`, `0xb4`, `0xb6`, `0xbd`, `0xe1`, `0xe3`, `0xe4`, `0xe9`, `0xf9`, `0xfa`, `0xfc`, `0x101`, `0x104` and `0x108`. The layout above holds in all of them. A design that was worked on for years has steps of several. unc takes anything from `0x80` to `0x1ff`, so that a new version of Fusion doesn't empty the timeline.

### The order

A record with a `u32` count 32 bytes in and ids from 36 on, one every 11 bytes, lists the timeline in order. Several records look like that, and the right one is the one that has the most steps in it. It lists groups too. A group's record has its own count some 24 to 34 bytes in, and then its members.

A step that isn't on the list is a part of another step, such as the base feature inside a paste. Fusion doesn't show it.

Not every design has such a list that can be found. Then the order is that of the file, corrected by following each step's "step before". In an assembly each component has a chain of its own.

### Steps with no name

Fusion only stores a name for some kinds of step, or once a person has changed it. An unnamed one has the command's name as the first words in its record, such as `RemoveBody` and then `RemoveBody-Body15` for what it was used on. A step that puts in components is found by its ids: the occurrences it made have the ids just before its own.

### What an extrude does

For an extrude, a `u32` 28 bytes into the record is the operation. It is at 38 when the extrude starts from an offset, which the byte at 25 tells. The byte at 20 is 1 in both.

| Value | Operation | |
| --- | --- | --- |
| 1 | join | confirmed |
| 2 | cut | confirmed |
| 3 | intersect | seen in files, but not compared with what Fusion's dialog says |
| 4 | new body | confirmed |
| 5 | new component | inferred from the order of the dialog's list, never seen |

The same place in other kinds of step holds something else.

### Parameters

A parameter is a run of strings with a value at the end:

1. its expression, such as `4.1 in` or `width / 2`
2. a run of 8 to 16 zero bytes. After a text's quoted expression there is a 1 first
3. its role in the step
4. an empty string
5. its unit
6. its name, such as `d15`, or the name a person gave it
7. its value as a double, in Fusion's internal units

Roles met often:

| Kind of step | Roles |
| --- | --- |
| extrude | `AlongDistance`, `AgainstDistance`, `TaperAngle`, `ProfileOffset` |
| revolve | `AlongAngle`, `TotalAngle` |
| fillet | `Radius`, `TangencyWeight` |
| offset, shell | `Offset` |
| thread | `ThreadLength`, `ThreadOffset` |
| sketch | `Linear Dimension-1`, `Diameter Dimension-1`, `Radial Dimension-1`, `Angular Dimension-1`, `Text 1-Text`, `Text 1-Height` |
| pattern | `C-Pattern-1-Count`, `C-Pattern-1-Angle`, `R-Pattern-1-uCount` and the like |
| joint | `alignAngle`, `alignOffsetX`, `alignOffsetY`, `alignOffsetZ`, `RotateAngle`, `RotateMinimum`, `RotateMaximum`, `SlideMinimum`, `SlideMaximum`, `SlideRest` |

Nothing found so far links a parameter to its step, so unc goes by place in the file: a sketch's go to the last sketch before them, and any other to the last step before it. That is right for nearly all modelling steps. It is **known to be wrong for joints**, whose parameters are written somewhere else and so are credited to some other step.

## Joints

Joints are steps in the timeline, with the parameters above. That is all that is read. Which two parts a joint holds, its axis and its limits haven't been found. A part that a joint moved is drawn where it ended up, which the [records of places](#where-things-have-been-moved-to) give.

## Which way is up

A design can be Y up or Z up, and its view cube can have been turned over. This isn't stored as a plain setting anywhere that was found. The named views are: top, front, right and home, in that order, each a camera and then its name in the language Fusion ran in.

The cameras are found by their field of view, a double whose bytes are `0c 26 f7 f8 41 44 d9 3f`. Counting from the first of those bytes:

| At | What |
| --- | --- |
| +8 | the eye, three doubles |
| +36 | the target |
| +60 | the up vector |

The front view's up is the design's up, and it must be the axis that the top view looks down along. The two agreed in several hundred designs. Any of the six directions can be up, −Z included.

## Appearances and materials

Each `.protein` file is a small zip of its own, with everything in a folder named by a GUID. Two entries are read: `AssetData/InstanceProperties.bin` and `AssetData/DefinitionIteratorProperties.bin`.

The archive also has the schemas of the records in it, as XML in `Schemas/`: `PrismMetalSchema.xml`, `PrismCommonSchema.xml` and so on. They name every field with its type, its default and a label (`surface_albedo`, `metal_f0`), and which schema each builds on. unc doesn't use them, and finds the few fields it needs by position. Anyone who wants the rest of an appearance (its roughness or its bump map) should start there. How the fields of a schema are laid out one after another in the binary records hasn't been worked out in full.

### Blocks

Both are kept in blocks, after a 16-byte header. Each block is 136 bytes: an `i32` with the number of the block that carries on from this one, or −1, a `u16` with how many of its bytes are used and a flag, and 128 bytes of data. A record can end in the middle of a number, so the blocks have to be joined up before anything is read from them.

### Instance records

Each is a schema's name (`PrismOpaqueSchema`, `PrismMetalSchema`, `PrismLayeredSchema`, `PrismTransparentSchema`, `GenericSchema`, or a physical one such as `PhysMatSchema` and `StructuralMetalSchema`), four bytes, the appearance's id, two more strings (the library appearance it was made from, ending in something like `:Prism-256`, and the schema's id), and then its fields.

One appearance has several records. The one to use has a Prism schema and an id ending in `_Post2015`.

A Prism record's fields start with a zero and a `u32` for the kind, probably the schemas' `interior_model`:

| Kind | | Its colour |
| --- | --- | --- |
| 0 | opaque | 8 bytes into the fields |
| 1 | metal | 8 |
| 2 | layered | 21 |

A colour is four doubles: red, green and blue from 0 to 1, in sRGB, and an alpha. The alpha is 1, or 0 in an appearance from Autodesk's cloud library, where it means nothing.

Beside it is a Generic record, which has the transparency. Its fields are found by its light filter, which is white: four doubles of 1. From there the transparency is at +45, the red, green and blue at −124, −116 and −108, the alpha at −100 and the cutout, which is 1, at −133. Some files have four bytes fewer on one side.

Some appearances take their colour from a picture: raw metals, leathers, woods and fabrics. Such a record has white for its colour, and 38 bytes past it the id of a `UnifiedBitmapSchema` record that has the picture's file name. The picture is in Fusion's own library and not in the file. unc knows a stand-in colour for raw copper, and the others stay white.

### Physical materials

The appearance of a physical material has `_physmat_aspects:` in its library string. The material's density is in the record with the `Structural…Schema`, as the first double that could be one: 100 to 25,000 within 500 bytes. Going by "the first plausible number" is a guess, but it has given the right density for the materials it was compared with. After `Autodesk.Material Classifications.` comes its class, such as `Metal.Ferrous.Carbon Steel`. The name a person sees isn't stored. Only the library's id is, and unc knows the usual ones.

### Names

`DefinitionIteratorProperties.bin` has, for each: a schema's name and a zero byte, the asset's id twice, a count of categories and each of them, then the name, such as "Steel - satin". One from the cloud library has its name and its schema's in place of the two ids, and its own id only in the name of its picture (`cloud/thumbnail/1/Prism-168.jpg`).

## How this was worked out

- **Ids first.** Knowing the ids of the components from `ComponentsRoot`, every other place an id appears could be looked for. Lists show up as ids at an even spacing after their count.
- **Values that are known from elsewhere.** Areas, volumes and centres were found by searching for the doubles that the meshes give. Placements were found as sixteen doubles that make a rigid matrix.
- **Fusion's own thumbnails**, which nearly every design has, and STEP exports from Autodesk's software settled where a part belongs and what colour it is.
- **Many files at once.** A place that holds in one file often holds by chance. Each was kept only if it held in all, or in all of one layout.

Dead ends:

- **Fixed class numbers.** The first reader used 457, 478, 471 and 393, and failed on most other files.
- **Taking every record with a path.** Some are left over, which put parts where they had been before.
- **Fixed positions for names.** 612 bytes holds for one layout only.
- **Numbering an unnamed component as Fusion does.** Its number isn't in the segment.

## What isn't known

- what the class numbers are, other than by finding them in each file
- the layout of most classes. Well over a hundred appear in a typical design, and about ten are read
- joints: which parts, axes and limits
- which step a parameter belongs to, other than by its place in the file
- what a sketch is made of: its curves come from the scene, and its constraints aren't read
- the selections behind a step: which edges a fillet is on, or which profile an extrude used
- user parameters as a table, and configurations
- whether 5 is really "new component" in an extrude, and whether 3 always reads as "intersect" in Fusion
- the binary layout of an appearance's other fields: textures, roughness and so on
