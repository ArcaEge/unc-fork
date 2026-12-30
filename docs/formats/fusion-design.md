# Fusion's design segment

`FusionDesignSegmentType1/BulkStream.dat` (or `Design1/BulkStream.dat`) in the design's [`[Active]` folder](fusion.md#f3d) holds what the design is made of. It is where names, structure, the timeline, parameters and measurements come from. Its layout isn't published. As on the [page before](fusion.md), what is stated plainly held in every file tried, and guesses are called that.

Numbers are little-endian. Lengths are in centimetres, angles in radians, density in kg/m³.

Beside it is `MetaStream.dat`, which says [where every record is and what class it has](#the-directory). That was worked out after most of this page, and unc only uses it for [joints](fusion-joints.md). Much of the page is therefore about how to **find** things without it, by what the records do. Where a search has a limit ("within 2000 bytes"), that is the limit unc uses. It has worked, and isn't a rule of the format. A new reader should start from the directory and use the searches only for classes that have no GUID below.

## Records

The segment is one long run of records. Each starts the same way:

| At | Type | What |
| --- | --- | --- |
| +0 | `u32` | 3 |
| +4 | 3 bytes | ASCII digits: the record's class |
| +7 | `u64` | the record's id. unc has only met ids that fit in 32 bits, and checks that the upper half is zero |

So a record of class 457 with the id 25 starts

```
03 00 00 00  34 35 37  19 00 00 00 00 00 00 00
```

Call those first seven bytes a **tag**. "`tag+25`" below is 25 bytes after the first of them. The 3 is the length of the class's name, which is a number of three digits. A record has no length, so it ends where the next one starts. Without the directory, try every byte for a tag to find the records. `03 00 00 00` and three digits can also turn up by chance in the middle of a record, so nothing should break when one of them is not real.

**The class numbers differ from file to file.** In one older layout a component is 457, an occurrence 478, a component's list of bodies 471 and its list of sketches 393. Other files number the same classes in their own way. [The directory](#the-directory) gives each number's GUID, which is the same in every file. Without it, a class is found by what its records do, as described for each below.

A class can also have records of several layouts, since a record keeps the format version it was last saved with.

### Strings and lists

A string is a `u32` count of characters, then ASCII or UTF-16. They are UTF-16 unless this page says otherwise. The names `ComponentsRoot`, `BodiesRoot` and `rootInstance` are ASCII.

A **list of ids** is laid out so nearly everywhere:

| At | Type | What |
| --- | --- | --- |
| +0 | `u32` | how many. unc takes at most 10,000 |
| +4 + 11k | byte | 1 |
| +5 + 11k | `u64` | the id |
| +13 + 11k | 2 bytes | zero |

Two others appear: 15 bytes for each in a path, and 26 where a path is repeated.

To find a list whose place isn't known, try each byte in the range for a count followed by that many entries that each start with a 1 and hold an id of the right kind. "The right kind" is what makes this safe: a list of occurrences holds only ids of occurrences.

Ids are handed out in turn, so a larger id was made later. Much of what follows leans on that.

### Matrices

A placement is sixteen doubles, **row by row**:

```
x' = m[0]·x + m[1]·y + m[2]·z  + m[3]
y' = m[4]·x + m[5]·y + m[6]·z  + m[7]
z' = m[8]·x + m[9]·y + m[10]·z + m[11]
```

and `m[12]` to `m[15]` are 0, 0, 0, 1. Take sixteen doubles for a placement only when those four are exact, each row's first three have a length of 1 to within 1e-6, and no value is over 1e6. (The [scene's](fusion.md#fields-beside-the-labels) are floats, and column by column.)

To find every placement in a segment, look for the last double, 1.0: 24 zero bytes, six more zeros, then `f0 3f`. The matrix starts 127 bytes before the `3f`.

## The directory

`MetaStream.dat`, beside each `BulkStream.dat`, lists the segment's classes and where each record is. Strings here are a `u32` length and ASCII, unless it says otherwise.

It starts with the segment's type (`FusionDesignSegmentType`, or `Design` in older files), an empty string, and a GUID of 36 characters in UTF-16, all zeros. Then come some numbers, whose count differs between old and new files. In newer ones the segment's type and the name `Fusion` are among them. The easiest way past them is to look for the next `24 00 00 00`, the length of the first class's GUID. The `u32` right before it is how many classes there are.

Each class:

| Type | What |
| --- | --- |
| string | its GUID |
| string | the GUID of the class it builds on, or empty |
| `u32` | the version its records were written with. It can be 0 |
| string | the part of Fusion it is from, like `Fusion`, `MSketch`, `Geometry`, `Component` or `Body`. It can be empty |
| `u32` | how many records it has, often 0 |
| `u64` each | their ids |

**The first class is number 256, the next 257**, and so on. Those are the three digits in the records' tags.

After the last class:

| Type | What |
| --- | --- |
| `u32`, and as many `u64` | ids of records that are probably the ones to start from |
| `u32`, and as many pairs of `u64` | the first table: an id, and where its record starts in `BulkStream.dat` |
| `u32`, and as many pairs of `u64` | the second table, laid out the same |
| `u64` | a number above all ids, probably the next one to give out |
| 3 bytes | not known |
| `u32`, and as many strings with a `u32` each | parts of Fusion with their versions |

Every id is in the first table once. An id that is in the second as well has a **second record**, with the same id and another class. That class is always one that the first builds on, at any depth. So some things are written in two pieces: what the class adds itself, and what it has from the class it builds on. A search that takes the first record it meets with some id can get either piece.

A record ends where the next one in either table starts.

All of this was tried on 39 segments with some 280,000 records, of old and new files. Every place in both tables is a tag with the right id, and in the first with the right class too.

### Classes by GUID

Those of [sketches](fusion-sketches.md#the-classes) and of [joints](fusion-joints.md#the-classes) are on their own pages. These are the steps that have parameters, by the name in their records and the roles of their parameters. The GUIDs don't depend on the language that Fusion ran in, unlike the names of steps:

| Class GUID | Step |
| --- | --- |
| `DD405BC2-D673-44F0-8833-5CB2A1C186C7` | extrude |
| `E3849A15-2FC6-42A0-AF3A-2F1D7273B406` | revolve |
| `FCBB1707-4450-46B3-9E65-0F61682EA8CA` | sweep |
| `A07D5F17-68CB-464D-9935-BF68E98A865F` | fillet |
| `F757D611-217B-4B72-9C41-B617BDCE43DA` | chamfer |
| `E8063467-BC05-4688-8196-AECB90F0EFEE` | shell |
| `F4163A07-9E71-4C46-BD92-ACE5B5B40BED` | draft |
| `D45FD6C4-161B-4240-BFAC-83A7C2C97A0C` | scale |
| `584D9526-EF22-4F6F-9FE1-5FCF1F3CE575` | thread |
| `D087EFE5-2D28-42e6-BB45-61739E7D0204` | offset faces |
| `C3A9ECCE-7D25-4432-A645-3A0D9687F22A` | emboss |
| `64E40C8E-E564-469C-8690-5C4E77C1B02C` | move |
| `04A353F2-AA37-4163-9D4D-A07A7AA9AFA5` | sphere |
| `D1728651-3640-4CCF-8083-AF7703013978` | mirror |
| `11F1A5CE-2B57-4476-8480-6994621493C9` | circular pattern (inferred from its parameters) |
| `B0B3D9E5-1C25-47BC-ABCD-E723F193DF1B` | pattern on a path |
| `D869265F-F339-4751-A066-91D30F81FF08` | construction plane |
| `8DFDD543-F823-43AA-BDAF-C638E023F0A0` | joint |
| `AA8B3D40-B67D-4AF1-B3CF-E1E00279B5F0` | as-built joint, rigid group |
| `D0F69AAA-7BA0-4C9C-8A6D-7D01ADB39593` | constraint between parts |
| `02E8AA49-08B8-439C-A8C7-221BE20143D8` | joint origin |
| `29098FE8-08FC-4FD8-9D31-42CF164F73EB` | motion link |

## Components

`ComponentsRoot` is written twice. Right after the last letter of the second is a list of the components' ids in the order they were made, the root first.

An unnamed component is called "Component" and its place in that list, the root being 0. Fusion's own number isn't stored, so it can differ where components were deleted.

`rootInstance` marks the root's occurrence, whose id is the `u32` 12 bytes before the first letter.

### Which class is the components'

Count, for each class, how many different ids from that list its records have. The class with the most is the components'. Two are often level, since each component has a second record of another class. Then take the one with more records that have a string 612 bytes in, and if that is level too, the one met first in the file. If 457 is level with the best, take 457, and the file is of the **older layout** that the table below speaks of.

The first record of that class with a component's id is that component's. What is between it and the next component's record belongs to it, and is called its **section** here.

### A component's record

| What | Where |
| --- | --- |
| its name | in the older layout, a string at `tag+612`. A date there (`2020-01-31…`) is no name |
| its name, in others | go through the strings from `tag+100` to `tag+2000`. After the second GUID in lower case, the next string is the name. If a string starting `BREP.` comes first, it was never named |
| the occurrences in it | the first list of occurrence ids between `tag+400` and `tag+2000`. With hundreds of occurrences there may be none: then the first between `+15` and `+100` of the next four records |
| its bodies | the first list of [body ids](#light-bulbs) after `tag+400`, up to 60,000 bytes past where the occurrences were found. In the older layout, the list 30 bytes into the next record of class 471 with an id that isn't zero |
| its sketches | in the older layout, the list 78 bytes into the next record of class 393. Not found in others |
| its B-rep file | see [which shape is whose](#which-shape-is-whose) |

In the strings for a name, take only those of 2 to 64 printable characters.

Several lists of occurrences can follow one another. The first is what is there now, and the later ones are what single steps made.

The root's name isn't in its record. Find the string `arrangementsContainer` in the first 64 KB. Within 4000 bytes after it, the root's name is the first string of 1 to 80 printable characters that isn't a GUID and doesn't start with `PrismMaterial`, `BREP.` or `ProteinAsset`.

## Occurrences

| At | Type | What |
| --- | --- | --- |
| `tag+7` | `u64` | its id |
| +20 | byte | 1 |
| +24 | byte | 1 |
| +25 | `u64` | its component's id |
| +209 | 16 doubles | its placement in the component it sits in, in some layouts |

The occurrences' class is the one whose records, laid out like that, name the most different components other than the root. The record's own id must not be a component's.

Where there is no placement at +209, it is the **last** placement anywhere in the record. When there is none at all the occurrence was never moved.

Starting at the root component and following each component's list of occurrences gives the whole tree. Stop at some depth (unc: 32), in case a damaged file goes round.

### Occurrences of linked designs

An occurrence of a linked design has the GUID of its reference as a UTF-16 string (see [Linked designs](fusion.md#linked-designs)). Look for the text of each GUID that `RedirectionsStream.dat` lists. The occurrence's record is the one with the last tag before it, within 6000 bytes, and its id is that record's. The placement starts 136 bytes before the first character of the GUID.

### Where things have been moved to

The placement in the occurrence's record is where it was put in. What a joint or a drag did after that is kept elsewhere, in two ways. The first wins where both say something.

**1. A record with a path** says where one thing is now. See [below](#records-with-a-path).

**2. A record of places** lists all the places one occurrence has had, in the whole design, oldest first. It is any record with two or more placements in it, where the byte 12 before the first placement is a 1. The `u64` after that byte is an id, and leads to the occurrence:

1. find the records with that id
2. in each, between `+14` and `+120`, find the first 1 that is followed by the `u64` id of some other record (over 20, to pass over small numbers)
3. do the same in the records with that id. What the last one names is the occurrence

Work out where the occurrence is without this record. If the first of its places is that (to within 0.001 in every number), the last of its places is where it is now. If not, the record is about another copy.

## Records with a path

These say something about one thing by the path to it: its component and every occurrence it is in.

| At | Type | What |
| --- | --- | --- |
| `tag+19` | byte | 1 |
| +20 | `u32` | how many ids, 1 to 40 |
| +24 | | the ids, one after another |

An id is one of these:

| Kind | Bytes | Layout |
| --- | --- | --- |
| of this design | 15 | a 1, the `u64` id, 6 more |
| inside a linked design | 64 | a 1, the `u64` id, a 1 (at +9), that design's number, a GUID with its length of 36 at +19 |

Call the first byte after the last id `end`. The ids are in no set order, so compare paths by their ids sorted.

### Which of them count

**Not every such record still counts.** When something is moved into another component, the record for its old path stays behind. One record lists those in force: a `u32` count at `tag+21`, and ids from `tag+25`, 11 bytes each. Of all records that can be read so, it is the one with the longest list in which every id is a record with a path. (A few it lists can have lost their path, and have a 0 at `tag+19`. They are of a class that others on the list have, and are now about nothing.)

Using all the records instead puts parts back where they once were.

### What they say

The class says which of three things a record is. A place, a look and a light bulb can start with the same bytes, so find the class for places first: of the records on that list, the class that most often has a placement at `end+2`.

**A place**, in the class for places:

| At | What |
| --- | --- |
| `end+2` | a placement, in the whole design |
| or `end` | a 0 and a 1, with no placement: exactly where the design is, so the identity |
| after either | the ids again, 26 bytes each, and within 112 bytes after them the id of an appearance, if it has one there |

**An appearance** alone: its [id](fusion.md#labels-and-how-to-find-them) as a string at `end+30`. An id that starts with eight zeros was taken away again.

**Whether it is shown**, in any class but that for places:

| At | Type | What |
| --- | --- | --- |
| `end` | byte | 0 |
| `end+1` | byte | 1 if it is shown, 0 if it is hidden |
| `end+2` | `u32` | how many ids follow |
| `end+6` | list | the occurrences, outermost first, 11 bytes each |

With a count of 0 and a 3 at `end+6`, it is about whatever the path as a whole names.

### Finding the record for an occurrence

For an occurrence of component `c` inside the occurrences `o1` (outermost) to `on`, itself the last: look up the path {`c`, `o1` … `on`}. If there is none, leave out `o1`, then `o2`, and so on, since a record can leave out the outer ones. The place it gives is in the whole design, so it replaces everything worked out from the occurrences round it.

An occurrence of a linked design has no component of this design. Its path has the occurrences and one id inside the linked design.

A path with more than that inside a linked design is how an assembly moves, hides or paints one part of a design it links to without changing that design.

## Bodies

`BodiesRoot`, like `ComponentsRoot`, is written twice, and the list of all bodies comes right after the second. A design with no body may lack it.

### A body's record

It is known by a string made of `0_` or `1_` and the body's own id in decimal, within 120 bytes after a tag that has that id. Let `at` be **4 bytes past the end of that string**.

| At | Type | What |
| --- | --- | --- |
| `at` | double | surface area, cm² |
| +8 | double | a small number, 0 to about 0.003, or −1 where the area is 0. Probably how exact the area is (inferred) |
| +16, +24, +32 | doubles | centre of mass, in the component's coordinates |
| +40 | double | the same kind of small number for the volume |
| +48, +56, +64 | doubles | moments of volume Ixx, Iyy, Izz about the component's origin, in cm⁵ |
| +72, +80, +88 | doubles | products of inertia for xy, xz and yz, with the usual minus sign |
| +172 | double | volume, cm³ |

These are what Fusion shows under Properties. They agree with the meshes to within 0.3%. The moments are of volume. Multiplied by the density they are of mass. About the centre of mass *c*, with volume V:

```
Ixx' = Ixx − V·(cy² + cz²)      Ixy' = −Pxy − V·cx·cy     (as ∫xy, without the minus sign)
```

and the same for the others with their own axes.

**Its number.** The first GUID string (36 characters, either case) starting 12 to 600 bytes after the end of the `0_` string. The `u32` 16 bytes after that GUID's last character is the number in the body's name, as in "Body3". Fusion counts for each component, and a body keeps its number when it moves to another one.

**Its materials** follow the GUID, each within 900 bytes of the one before:

1. an id, as [an appearance's](fusion.md#labels-and-how-to-find-them)
2. right after it the library's id, written the same way
3. four bytes
4. a string: what it is called in the library

There is one for each face with an appearance of its own, then one for the physical material, called something like `PrismMaterial-018` (`^\w*Material\w*[-_]\d+$`), then one for the body's appearance, like `Prism-256`. That last one repeats the material's when the body was given none. So the body's appearance is the entry after the physical material. If none is called like a material, it is the second entry.

**Its name**, if it was renamed, is a string that ends exactly 28 bytes before the length of its appearance's id. unc looks for one that starts 34 to 160 bytes before.

**An area of zero** means that a later step used the body up, as the tool of a combine for example. Fusion lists it nowhere.

### Light bulbs

A separate record says whether a body is shown. Find the length 36 of a GUID string between `tag+15` and `tag+40`, and count from it:

| At | Type | What |
| --- | --- | --- |
| +0 | `u32` | 36 |
| +4 | 72 bytes | the GUID |
| +76 | byte | 1 when it is hidden |
| +77 | byte | 1 when it is shown |
| +78 | byte | 1 |
| +79 | `u64` | the body's id |

A body is hidden if +76 is 1 **or** +77 is 0. Older files may have no such record.

These records also tell which class the bodies' own records are: the one that has the most of these ids. All ids of that class whose record has `_` and its own id within 200 bytes are bodies, with a light bulb or without. That is the set to look for lists of bodies with.

A design made by importing an assembly can have neither light bulbs nor bodies' records of that kind. There is then no such set, and nothing to filter by: every body in a component's B-rep file is the component's. Don't put the ids after `BodiesRoot` in its place. That list stands inside the root component's section, so the root would seem to have every body in the design.

### Sculpted bodies

What is shaped in a form is a T-spline body, of class `FA1F0081-…`. The Form step, of class `6C90740C-…`, has the ids of its sculpted bodies in its record, each after a 1, and makes the solids or surfaces from them that the design goes on with. In the scene a body's id is the big-endian `u32` 13 bytes before the label `Body`, as a component's is. A drawn body that a Form step has isn't shown in Fusion. One that no step has would be a body like any other (inferred: no such file was at hand).

What a form made can all be used up later, or put in other components. The component it was made in then has no bodies, though its B-rep file still has the shapes. A component's record leads to its list of bodies: of the ids in its first 200 bytes, each after a 1, the one of class `CD57BC48-…`. How many it has is the `u32` at `tag+30` there, and the ids are from `tag+34`, 11 bytes each. unc only uses this where there is a form, to tell shapes that are left over from bodies that were hidden.

### Matching drawn bodies to records

The scene doesn't say which body record a mesh belongs to. unc takes, for each mesh, the records whose area is within 1% of the mesh's, and of those the one whose centre of mass is nearest. A record is used once. What is left over with an area above zero was hidden.

### Which shape is whose

A record names each B-rep file: the string `BREP.` with a GUID and `.smb` or `.smbh`. The record is the one with the last tag at least 20 bytes before that string, up to 8192 back. It pairs the numbers that the B-rep file knows its bodies by with their ids here:

| Layout | Pairs |
| --- | --- |
| newer | a `u32` count at `tag+21`, then from `tag+25` 16 bytes each: the number and the body's id, both `u64` |
| older | no count. The first pair is at `tag+36`, 16 bytes each, laid out the same. They go on while the byte before the body's id is 0 or 1 and the name hasn't been reached |

Try the newer one first. It fits only if the upper half of every number is zero, no id is zero and the pairs end before the name.

A component's file is then, in this order:

1. the first file its own record names, as a string within 2400 bytes of its tag
2. the first 1 after `tag+400` in its section that is followed by the `u64` id of a record that names a file. Where the design has any `.smbh` files, only those count
3. the only `.smbh` there is, if there is one component

Things to watch for:

- the file found can be one that a step took a body from. If it has none of the bodies the component lists, use the `.smbh` that does. Sometimes only a `.smb` does
- a design can keep the same bodies twice, in a `.smbh` with the history and a `.smb` without. The component names the first, and only the second has pairs. If just one component's file has no pairs, and just one file with pairs is nobody's, those two go together. The bodies are in the same order
- a B-rep file still holds bodies that are gone from the component. Only those that the component lists count
- where the file has none of the numbers in the pairs, go by order

Hidden bodies have no mesh in the scene, but their exact shapes are in the B-rep files like any other's.

## The timeline

### A step

There is a name in a step's record, and what is around it gives the rest. Let `n` be the position of the name's length, and `q` the first byte after the 1 that ends the run of zeros below.

| At | Type | What |
| --- | --- | --- |
| `n − 4` | `i32` | the step's own number, which is also the [state](fusion-brep.md#the-history) it left in the modelling history |
| `n` | string | the name, 1 to 48 characters |
| right after | `u32` | a number that is part of the name, or 0: `Extrude` and 3 is "Extrude3" |
| right after | 12 to 18 bytes | zeros |
| right after | byte | 1 |
| `q` | `u32` | what the step made. For a sketch it is an id just past the sketch's own |
| `q + 11` | `i32` | the number of the step before it |
| `q + 15` | `u32` | the format version it was saved with |
| `q + 27` | `u32` | the version again, mostly the same |
| `q + 31` | byte | 1 |

If the byte at `q + 10` is 1, the step has ten more bytes there, and the last four rows are ten bytes further on. Combines and joints are like that.

To find the steps, try every byte for `n`. A place is a step only if all of this fits: the length, no control characters in the name, a number up to 100,000, the run of zeros and the 1, both versions, and the 1 at the end. After a step, go on from `q`.

Sketches and construction geometry have −1 for both numbers.

The versions met so far run from `0xa5` to `0x108`: `0xa5`, `0xb4`, `0xb6`, `0xbd`, `0xe1`, `0xe3`, `0xe4`, `0xe9`, `0xf9`, `0xfa`, `0xfc`, `0x101`, `0x104` and `0x108`. The layout above holds in all of them. A design that was worked on for years has steps of several. unc takes anything from `0x80` to `0x1ff`, so that a new version of Fusion doesn't empty the timeline.

A step's record is the one with the last tag before `n`, at most 6000 bytes back. Its id is what the next part goes by.

### The order

One record lists the timeline: a `u32` count at `tag+32` and a list's entries from `tag+36`. Several records look like that. For each, count how many of its ids are steps' records. Leave out any where that is under half, and take the one with the largest (steps)² / count.

The ids are the timeline from left to right, but not all of them are steps:

- **a group** is listed before its members. Its record has a list of its own, whose count is somewhere from `tag+24` to `tag+34`, with ids that are on the timeline too
- an id with no name in its record is a [step with no name](#steps-with-no-name)

A step that isn't on the list is a part of another step, such as the base feature inside a paste. Fusion doesn't show it.

Not every design has such a list that can be found. Then:

1. take the steps in the order of the file
2. leave out the sketches, and join the others into chains: a step whose "step before" is no other step's number starts one, and each is followed by the step that names it. In an assembly each component has a chain of its own
3. put each chain's steps, in the chain's order, into the places that those same steps had in the file
4. put the sketches back where they were

A sketch that came in with a pasted component isn't on Fusion's timeline. Without the list, it is known by its version, which is older than that of every step that isn't a sketch, and by coming after the record of a component other than the root.

### Steps with no name

Fusion only stores a name for some kinds of step, or once a person has changed it. For a step without:

- the first string of 4 to 60 letters starting with a capital, 20 to 400 bytes into its record, is the command. Within 700 bytes, a string that starts with the command and a hyphen says what it was used on: `RemoveBody`, then `RemoveBody-Body15`
- if there is no such string, a name may still follow within 4000 bytes, after something else
- a step that puts in components is known by its ids. The occurrences it made have ids between that of the step before it (the next smaller id on the list) and its own
- a step that inserts a linked design has the design's GUID after it. unc gives each such GUID to the last step before it called "Insert"

### What an extrude does

In an extrude's record the byte at `tag+20` is 1. The operation is the `u32` at `tag+28`, or at `tag+38` if the byte at `tag+25` is 1, which is when the extrude starts from an offset.

| Value | Operation | |
| --- | --- | --- |
| 1 | join | confirmed |
| 2 | cut | confirmed |
| 3 | intersect | seen in files, but not compared with what Fusion's dialog says |
| 4 | new body | confirmed |
| 5 | new component | inferred from the order of the dialog's list, never seen |

The same place in other kinds of step holds something else. What kind a step is shows only in its name, which is in the language Fusion ran in.

### Parameters

A parameter is a run of strings with a value at the end:

1. its expression, 1 to 60 characters with a digit in it, such as `4.1 in` or `width / 2`. A sketch's text has the text itself in quotes, `'like this'`
2. after a quoted expression only, a 1
3. 8 to 16 zero bytes
4. its role in the step, a letter and then letters, digits, spaces, `_` and `-`
5. a string, usually empty
6. its unit
7. its name, such as `d15`, or the name a person gave it: a letter or `_`, then letters, digits and `_`
8. its value as a double, in centimetres or radians

Try every byte for the first length. All of the strings are UTF-16, up to 80 characters.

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

A parameter's own record [links to its step](fusion-sketches.md#parameters), so that says which step it belongs to. unc finds it without the directory:

1. the expression starts 50 bytes into a record, which at `tag+39` has a 1 and the `u64` id of the parameter's record
2. that record has a `u32` of 1 at `tag+20`, then a 1 and the `u64` id of the step's record at `tag+24`. As a check, a 1 and the id of the expression's record come within 80 bytes of the tag
3. the step is the one whose name is in a record with that id, or the step with no name that has it

A step that isn't on the timeline can have parameters too, and unc leaves those out.

Going by place in the file instead mostly works for modelling steps, and is wrong for joints, whose parameters are written somewhere else. unc does so only for a parameter with no such links: a role with `Dimension` in it, or starting `R-Pattern`, `C-Pattern` or `Text` and a number, goes to the last sketch before it, and any other to the last step before it that isn't a sketch.

### Names of sketches

A sketch's name is its step's name. In the older layout, a component's list of sketch ids is in the order the scene draws them, and the name of each is that of the sketch step with the next larger `u32` at `q`, at most 64 more. In others, sort the sketch steps by that number, and use them in order for the scene's sketches, but only if there are as many of one as of the other.

## Joints

Joints are steps in the timeline, with the parameters above. Which parts a joint holds, its axis and its limits have [a page of their own](fusion-joints.md). A part that a joint moved is drawn where it ended up, which the [records of places](#where-things-have-been-moved-to) give.

## Which way is up

A design can be Y up or Z up, and its view cube can have been turned over. This isn't stored as a plain setting anywhere that was found. The named views are: top, front, right and home, in that order, each a camera and then its name in the language Fusion ran in.

The cameras are found by their field of view, a double whose bytes are `0c 26 f7 f8 41 44 d9 3f`. Counting from the first of those bytes:

| At | Type | What |
| --- | --- | --- |
| +8 | 3 doubles | the eye |
| +36 | 3 doubles | the target |
| +60 | 3 doubles | the up vector |

Go through them in order. Take the first two that follow each other within 600 bytes where the second's up is along an axis, and is the same as the first's direction from target to eye. The first is the top view and the second the front view, and the front view's up is the design's. "Along an axis" is one part being over 0.99 of the vector's length.

The two agreed in several hundred designs. Any of the six directions can be up, −Z included.

## Appearances and materials

Each `.protein` file is a small zip of its own, with everything in a folder named by a GUID. Two entries are read: `AssetData/InstanceProperties.bin` and `AssetData/DefinitionIteratorProperties.bin`.

The archive also has the schemas of the records in it, as XML in `Schemas/`: `PrismMetalSchema.xml`, `PrismCommonSchema.xml` and so on. They name every field with its type, its default and a label (`surface_albedo`, `metal_f0`), and which schema each builds on. unc doesn't use them, and finds the few fields it needs by position. Anyone who wants the rest of an appearance (its roughness or its bump map) should start there. How the fields of a schema are laid out one after another in the binary records hasn't been worked out in full.

### Blocks

Both files are kept in blocks, after a 16-byte header whose first `u32` is 136, the size of a block:

| At | Type | What |
| --- | --- | --- |
| +0 | `i32` | the number of the block that carries on from this one, counted from 0, or −1 |
| +4 | `u16` | how many of its bytes are used, up to 128 |
| +6 | `u16` | a flag, set on the first block of a record |
| +8 | 128 bytes | data |

A record can end in the middle of a number, so join the blocks up before reading anything. For each block in order that hasn't been used, add its used bytes to the output, go on to the block it names, and so on until −1. Everything below is about the result.

Strings in these files are a `u32` length and then **ASCII**.

### Instance records

1. a schema's name with no length: `PrismOpaqueSchema`, `PrismMetalSchema`, `PrismLayeredSchema`, `PrismTransparentSchema`, `GenericSchema`, or a physical one such as `PhysMatSchema` and `StructuralMetalSchema`
2. four bytes, the length of the next
3. the appearance's id, a GUID in capitals and any number of `_Post2015`
4. a string: the library appearance it was made from. What comes after its last colon, like `Prism-256`, is that appearance's own id
5. a string: the schema's id
6. its fields

unc finds them by searching for the schema's name followed by a GUID.

One appearance has several records, all with the same GUID. Take its colour from the first with a Prism schema.

A Prism record's fields start with a `u32` of zero, and then a `u32` for the kind, probably the schemas' `interior_model`:

| Kind | | Its colour, from the first byte of the fields |
| --- | --- | --- |
| 0 | opaque | +8 |
| 1 | metal | +8 |
| 2 | layered | +21 |

A colour is four doubles: red, green and blue from 0 to 1, in sRGB, and an alpha. The alpha is 1, or 0 in an appearance from Autodesk's cloud library, where it means nothing. For any other kind, or if that isn't a colour, unc takes the first four doubles within 800 bytes that could be: three from 0 to 1, not all zero, and then exactly 1.

**Transparency** is in the Generic record beside it, and is found by its light filter, which is white: the first place within 700 bytes of the id with four doubles of 1. From there:

| At | Type | What |
| --- | --- | --- |
| −133 | double | the cutout, 1 |
| −124, −116, −108 | doubles | red, green, blue |
| −100 | double | alpha, 0 or 1 |
| +45 | double | transparency, 0 to 1 |

Some files have four bytes fewer on one side, so try each side with its offsets 4 nearer. If the transparency isn't zero, or the alpha is 0 (the cloud library), use this record's colour over the Prism one's. unc draws a transparency of *t* with an opacity of 1 − 0.7 *t*, since even clear glass shows a little.

Some appearances take their colour from a picture: raw metals, leathers, woods and fabrics. Such a record has white for its colour, and 38 bytes past the start of the colour a string: the id of a `UnifiedBitmapSchema` record that has the picture's file name within 2000 bytes. The picture is in Fusion's own library and not in the file. unc knows a stand-in colour for raw copper, and the others stay white.

### Physical materials

The appearance of a physical material has `_physmat_aspects:` in its library string. The material's density is after the name of a `Structural…Schema`: the first double from 100 to 25,000 with at most two decimals, trying every byte for 500 bytes. Going by "the first plausible number" is a guess, but it has given the right density for the materials it was compared with. After `Autodesk.Material Classifications.` comes its class, such as `Metal.Ferrous.Carbon Steel`. The name a person sees isn't stored. Only the library's id is, and unc knows the usual ones.

### Names

`DefinitionIteratorProperties.bin` has a record for each library appearance:

1. a schema's name with no length, and a zero byte
2. the asset's id, like `Prism-256`, twice, as two strings
3. a `u32` count of categories, up to 10, and each as a string
4. the name, such as "Steel - satin"

One from the cloud library has its name and its schema's in place of the two ids. Its own id is only in the name of its picture, within 400 bytes (`cloud/thumbnail/1/Prism-168.jpg`).

### A face's appearance, from its exact shape

A face in a B-rep file names a material by a GUID in lower case ([attributes](fusion-brep.md#attributes)). Find that GUID in the segment, in UTF-16. The first GUID in capitals within 480 bytes after it is the appearance's id.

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

- which class is what, for most of the GUIDs in the directory
- the layout of most classes. Well over a hundred appear in a typical design, and about ten are read
- some of [what a joint is made of](fusion-joints.md#what-isnt-known)
- some of [what a sketch is made of](fusion-sketches.md#what-isnt-known)
- the selections behind a step: which edges a fillet is on, or which profile an extrude used
- user parameters as a table, and configurations
- whether 5 is really "new component" in an extrude, and whether 3 always reads as "intersect" in Fusion
- the binary layout of an appearance's other fields: textures, roughness and so on
