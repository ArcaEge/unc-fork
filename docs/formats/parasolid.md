# Parasolid files: `.x_t`, `.x_b`

Parasolid is the modelling kernel under SolidWorks, NX, Solid Edge, Onshape and many more. Its "transmit" files carry exact shapes between them. `.xmt_txt` and `.xmt_bin` are the same under longer names, and [SolidWorks parts](solidworks.md#exact-shapes-and-their-history) hold transmits too.

Siemens has published how these files are written, in its "XT Format Reference" and in an annex of the JT file format's specification, and the list of nodes and fields for schema 13006. That is the base everything else builds on. What differs in other versions was worked out from files. Most say it themselves. `crates/parasolid` reads them, and `src/kernels/parasolid-schema.js` has the list of nodes.

Lengths are in metres.

## The header

A file usually begins with lines of text: a preamble of `*` and letters to test how characters survive a transfer, then `KEY=value;` in three parts, and a line starting `**END_OF_HEADER`. `APPL` is the program that wrote it, and `DATE` when. Line breaks can fall in the middle of a value. The header can be missing altogether, since a kernel can write a transmit with no file around it.

## The transmit

It starts with what form it is in:

| Starts | Form |
| --- | --- |
| `T` | text |
| `PS` | "neutral" binary, the big end of each number first |
| `B` | "bare" binary, the little end first |

Machine-dependent binary of other kinds may exist. None was met.

Then:

1. a string: who made it (`: TRANSMIT FILE created by modeller version 3701250`)
2. a string: the schema, see below
3. with a schema in three parts, a short number
4. a whole number: how many extra numbers follow each node for the program's own use, nearly always 0
5. the nodes

These two strings have a length of 4 bytes. Strings further on have one of 1 byte.

### Values as text

Numbers are separated by a space. A break of line can come anywhere, even inside a number, so all breaks are taken out before reading. True and false are `T` and `F`. A real number that isn't set is `?`, and **a vector that isn't set is a single `?`**, not three.

### Values as binary

| Letter | Value |
| --- | --- |
| `u` | byte |
| `c` | character |
| `l` | logical, a byte |
| `n` | 2-byte whole number |
| `w` | 2-byte character, UTF-16 |
| `d`, `t` | 4-byte whole number |
| `p` | a pointer to a node |
| `f` | double |
| `i` | interval, 2 doubles |
| `v` | vector, 3 doubles |
| `b` | box, 6 doubles |
| `h` | a point on an intersection curve, 3 doubles (11 inside [deltas](#deltas)) |

A real that isn't set is −31415800000000.0.

A **pointer** is a node's index in 2 bytes when it is small, and 4 when it isn't. With the first number `r`: if it is not negative the index is `r − 1`. If it is negative, a second number `q` follows, and the index is `q × 32767 − r − 1`. Index 0 means nothing.

### A node

1. its type, a 2-byte number. A 1 here ends the transmit, and a pointer follows it
2. the first time this type appears, in a transmit whose schema has three parts: [how its fields differ](#how-a-type-says-its-layout)
3. if its last field is of variable length, a 4-byte count
4. its index
5. its fields, in the order of the schema
6. the extra numbers from the header, if there are any

Nodes have no length and no names. One field too many or too few throws off everything after it. That makes an unknown layout impossible to skip, but also makes a right one easy to be sure of: a wrong one never reaches the end.

## Schemas

The schema's name says what layout the nodes have:

- `SCH_3701250_37102_13006`, three parts: written by version 37.01, whose layout is number 37102, and **the file says itself how each type differs from 13006**. Most files are like this
- `SCH_<program's version>_<layout>`, two parts: the file only names its layout, and says nothing more

### How a type says its layout

Before the first node of a type is a byte:

- **255**: the type is as in 13006
- otherwise, for a **type that 13006 has**, that byte is a count of fields, and letters follow, one for each step through the base's fields:

| Letter | Means |
| --- | --- |
| `C` | keep the next field |
| `D` | drop it |
| `I`, `A` | put in a new field here, described after the letter |
| `Z` | the end |

- for a **type that 13006 doesn't have**, the byte is how many fields it has. The type's name, a description and the fields follow

A field is described by its name, a 2-byte number that isn't 0 for a pointer, and how many elements it has as a pointer-style number: 0 for a single value, 1 for variable length (one more byte follows), or the size of the array. For anything but a pointer, its type letter is last, as a string.

### Files that only name their version

For these a reader needs the layout beforehand. unc has 13006 and a list of what changed. That was put together from files, and holds as far as they read to their end with it. It covers the nodes that files were seen to have, not every type there is.

| From version | Node | Change |
| --- | --- | --- |
| 9000 | `BODY` (12) | gains `owner` |
| 9008 | `LIST` (70) | gains `notransmit` |
| 10000 | `BODY` | gains `nom_geom_state` |
| 11000 | `HALFEDGE` (17) | gains `attributes_features` |
| 11000 | `ATTRIB_DEF` (80) | `legal_owners` goes from 13 entries to 14 |
| 12000 | `CURVE_DATA` (135) | gains `analytic_form` |
| 12100 | `ATTRIB_DEF` | gains `field_names` |
| 14000 | `LIST` | laid out anew, with fingers and blocks |
| 19000 | `BODY`, `POINTER_LIS_BLOCK` (74), `PART_XMT_BLOCK` (176) | index maps |
| 25000 | `BODY`, `REGION` (19) | `child`, `lowest_node_id`; `owner` |
| 26100 | `BODY` | `boundary_mesh` |
| 28100 | `BODY`, `ASSEMBLY` (10) | `mesh`, `polyline`; `LIMIT` (41) gains `term_use` |
| 30000 | `INTERSECTION` (38) | gains `intersection_data`, a new node (204) |
| 30100 | `BODY`, `ASSEMBLY` | `mesh_offset_data` |
| 33100 | `BODY`, `ASSEMBLY`, `TRANSFORM` (100) | `lattice`; `precision` |
| 34000 | `BODY`, `REGION`, `ATTRIB_DEF` | `boundary_lattice`; `frame`; 16 `legal_owners` |
| 37100 | `ATTRIB_DEF` | 17 `legal_owners` |

Before version 7 much more was different, and unc says so rather than guess. A change can have come a little before the version given for it, where no file from between was at hand.

## What a body is made of

`BODY` → `REGION` → `SHELL` → `FACE` → `LOOP` → `HALFEDGE` (a fin) → `EDGE` → `VERTEX` → `POINT`.

- A **region** is of type `S` where it is solid. Parasolid gives a face two sides, so a face has a `shell` behind it and a `front_shell` before it. Which of those belongs to a solid region says which side is the outside. A sheet has none.
- A face's `sense` says whether its normal is its surface's or the reverse, and the surface has a `sense` of its own. Both count.
- A **loop** runs with its face on the left, seen from the side its normal points to.
- An **edge** runs from its backward vertex to its forward one: the vertex of the fin with positive sense is where it ends. It goes along its curve when the curve's sense is positive.
- An edge with **no vertices** is closed, and goes once round from its curve's start.
- A **tolerant edge** has a `tolerance` and no curve. Its fins have one each, in the parameters of their own face (`SP_CURVE`). They agree only to within the tolerance.
- A body with edges and no faces is a wire. unc shows it as a sketch.

Parasolid's own precision is 1e-8 m, and points closer than that are the same.

## Curves

| Node | |
| --- | --- |
| `LINE`, `CIRCLE`, `ELLIPSE` | as you would expect, with a point or centre and unit vectors |
| `B_CURVE` | a NURBS: `NURBS_CURVE`, with its knots, how often each is repeated, and its points in nodes of their own. The points of a rational one are **already multiplied by their weight** |
| `TRIMMED_CURVE` | part of another curve, from `parm_1` to `parm_2`. It runs backwards where the curve under it is reversed |
| `SP_CURVE` | a B-curve in the two parameters of a surface |
| `INTERSECTION` | where two surfaces cross |

**An `INTERSECTION` has no formula.** It has its two surfaces and a `CHART`: some points along it, which can be far apart however much it bends between them. unc puts more points between, each moved until it is on both surfaces. Where two surfaces only touch, they don't pin the curve down across it, and the chart is all there is. Its two ends are `LIMIT` nodes.

## Surfaces

| Node | |
| --- | --- |
| `PLANE`, `CYLINDER`, `SPHERE` | as you would expect |
| `CONE` | its radius at its origin, with the sine and the cosine of the half angle. The radius can be 0: it is then given from its tip |
| `TORUS` | the major radius can be smaller than the minor, or negative. The tube then crosses the axis (an "apple" or a "lemon"), and only one of its two parts is meant |
| `B_SURFACE` | a NURBS, as for curves, in rows |
| `SWEPT_SURF` | a curve along a direction: C(u) + v D |
| `SPUN_SURF` | a curve turned about an axis |
| `OFFSET_SURF` | another surface moved along its normal. The distance has the sign of the sense of the surface under it |
| `BLENDED_EDGE` | a ball rolled along a spine, touching two surfaces: a fillet. The size of `range[0]` is its radius |
| `BLEND_BOUND` | where such a ball touches one of its surfaces. It only bounds blends, and is no face's own |

An offset of a plane, cylinder, cone, sphere or torus is another of its kind, and is turned into that. The others are measured from the surface under them.

**A `BLENDED_EDGE` is worked out, not read.** unc carries a frame along the spine without twisting it and takes the part of the circle that the face's loops cover. That is right for a ball of constant radius.

## Names, colours and density

Programs attach these as attributes: an `ATTRIBUTE` with an `owner`, a `definition` that leads to a name through its `identifier`, and `fields` that lead to values. The names under `SDL/` are Siemens' own, and most programs use them.

| Definition | Holds |
| --- | --- |
| `SDL/TYSA_COLOUR_2`, `SDL/TYSA_COLOUR` | red, green and blue from 0 to 1, on a face or a body. The first wins where both are there |
| `SDL/TYSA_DENSITY` | kg/m³ |
| `SDL/TYSA_TRANSLUCENCY`, `SDL/TYSA_TRANSLUCENCY_2` | how clear it is. Some programs write 0 to 1 and others 0 to 100 |
| `SDL/TYSA_UNAME`, `SDL/TYSA_NAME` | a name, in UTF-16 or in bytes |
| `ATTRIB_XPARASOLID_NAME`, `SWIMPLICITBODYNAME_ID`, `AdamsObjectName` | names by other programs |

unc prefers the names in the order given.

## Assemblies

An `ASSEMBLY` has `INSTANCE` nodes, each with a `part` (a body or another assembly) and a `TRANSFORM`. A point goes to x′ = (R x + t) · s, with the rotation written row by row, and the scale last and on both.

Programs put a number on an instance's name: Inventor ends it with `:3`, Onshape with ` <3>`.

## Deltas

SolidWorks keeps a part's history as a second transmit beside the first. It has the same header and node layouts, but isn't a plain list of nodes:

1. a `PARTITION` node, whose `current_pmark` is the mark that the first transmit stands at
2. `PMARK` nodes. Each has a `preceding`, the mark before it

After a `PMARK` that has a preceding one come the changes that lead **back** to it:

1. nodes to add, up to the 1 that ends a run
2. nodes to remove, each an index and a 2-byte number, up to an index of 0
3. a 4-byte number
4. nodes to put back as they were, up to the 1 that ends a run

Two things are different inside the changes: **a pointer has one more byte after it**, and a point of type `h` has 11 doubles, of which the first three are the position.

Going from `current_pmark` back mark by mark gives every state that was kept, newest first.

## Which way is up

It isn't stored. unc guesses from the program in the header and the way the flat faces point (`src/core/up.js`), as it does for [STEP](step.md#which-way-is-up).

## How sure this is

It was run over some 450 public files from many programs and versions. Of those that aren't older than 7, nearly all open, and more than 99.9% of their faces are drawn. Few `.x_b` files are public, so binary was tested mostly by rewriting text files in both binary forms: the shapes come out identical. Binary in SolidWorks parts is met all the time.

What tells a wrong reading from a right one:

- a wrong layout never ends at the end marker
- an edge's ends have to be on its curve, and its curve on both faces, to within 1e-8 m or the edge's tolerance

Dead ends:

- **Drawing an `INTERSECTION` as straight lines through its chart.** Charts can have two or three points for half a turn.
- **Trusting a curve's direction** at a closed edge, where both ends are the same point.
- **Reading `h` and pointers in deltas as elsewhere.** It works for a few nodes and then fails somewhere else.

## What isn't read or isn't known

- files from before version 7
- faces that are meshes (`MESH`) or lattices, as newer programs make of scans. They are left out and counted
- curves in the parameters of a rolling-ball blend, met in old files (schema 10004)
- blends of varying radius as exact surfaces
- what the short after a three-part schema and the numbers inside deltas mean
- attributes other than those above, and features such as groups
