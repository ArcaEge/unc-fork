# JT files

How unc reads `.jt` files (`src/formats/jt/`). Siemens has published the format, as the "JT File Format Reference" for versions 8.1, 9.5 and 10.0. This is what matters for drawing one, and what differs between versions.

## The file

It starts with 75 characters that have `Version 9.5 JT` or the like, a line end, one byte that is 1 where numbers have their big end first, four bytes, where the list of segments is, and the name of the first segment. Names are GUIDs. The list says where each segment is, how long, and what type of thing it has. Since version 10 places in the file take eight bytes, and most version numbers inside one byte rather than two. Version 8 has hardly any of those.

A segment repeats its name, type and length. Some types are packed as a whole: with zlib, or since 10 with LZMA, which files have as an `.xz` stream. What is inside is a list of elements, each with its length, a GUID for what type it is, and a number, up to one whose GUID is all ones.

## The tree

The first segment (type 1) has the nodes and their attributes, then the properties' values, then a table of which node has which.

| Node | What unc makes of it |
| --- | --- |
| partition, assembly, part, instance | a component |
| group | nothing of its own |
| level of detail | only its first child, which is the finest |
| switch | only the child that is chosen |
| shapes of all kinds | what is drawn, in the segment that the property `JT_LLPROP_SHAPEIMPL` names |

- A partition with a file's name and nothing below it is another JT file.
- A transform has 16 bits for which of its numbers are there, and the rest are those of no move. Some writers keep them in eight bytes each and say nothing of it, so how much is left of the element decides.
- A colour further down the tree counts over one higher up, unless that one is marked final and the lower isn't marked to count all the same.
- `JT_PROP_MEASUREMENT_UNITS` on a part or assembly has the units, and millimetres is the rule. `JT_PROP_NAME` has the name, which ends in `.part;0;0:`.

## Lists of numbers

Meshes are kept as lists of whole numbers, each packed in the way that came out smallest: as they are, in as few bits as they need, by how common each is (Huffman's codes in version 8, arithmetic coding in all), or split in two. Each number can be how far the real one is from a guess made from those before it. Version 8 has one layout for this, 9 another, and 10 that with other field sizes (`packets.js`).

## Meshes

**Version 8** has strips of triangles, every second one of which goes round the other way, and lists of points, normals and colours, either packed or whole. Whole, each corner has its texture, colour, normal and place after each other. Which triangles are one face's isn't said, so unc goes by where normals turn sharply.

**Versions 9 and 10** have the mesh turned inside out: how many corners each polygon has and how many polygons meet at each point, in the order that a walk over the surface finds them (`topology.js`). Holes are closed by polygons of their own that belong to no face. At each point, bits say which of the polygons there have a normal of their own. For a point with more polygons than fit in one number those bits are cut up, into 30, 30 and 4 in version 9 and 32 and 32 in 10.

A place is a whole number of steps between the least and the most of each axis, both ends included. A normal is one of eight corners of a ball, one of six wedges in that, and two angles.

## Exact shapes

A part can have its exact shape too: `JT_LLPROP_XTBREP` is a Parasolid file without its header, after a few numbers. unc draws the mesh, which has the colours, and reads this only where there is none.
