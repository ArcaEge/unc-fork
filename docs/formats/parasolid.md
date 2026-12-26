# Parasolid files: `.x_t`, `.x_b`

Parasolid is the modelling kernel under SolidWorks, NX, Solid Edge, Onshape and many more. Its "transmit" files carry exact shapes between them. `.xmt_txt` and `.xmt_bin` are the same under longer names, and [SolidWorks parts](solidworks.md#exact-shapes-and-their-history) hold transmits too.

Siemens has published how these files are written, in its "XT Format Reference" and in an annex of the JT file format's specification, and the list of nodes and fields for schema 13006. That is the base everything else builds on. What differs in other versions was worked out from files. Most say it themselves. `crates/parasolid` reads them. [The list of nodes](parasolid-schema.md) has a page of its own, since nothing can be read without it.

Lengths are in metres.

## The header

A file usually begins with lines of text: a preamble of `*` and letters to test how characters survive a transfer, then `KEY=value;` in three parts, and a line starting `**END_OF_HEADER`. `APPL` is the program that wrote it, and `DATE` when. Line breaks can fall in the middle of a value. The header can be missing altogether, since a kernel can write a transmit with no file around it.

The transmit starts on the line after the one that has `**END_OF_HEADER`, or at the first character that isn't white space where there is no such line. To read the values, take all line breaks out of the header first and look for `KEY=value;` with a key of capitals and `_`.

## The transmit

It starts with what form it is in:

| Starts | Form |
| --- | --- |
| `T` | text |
| `PS` | "neutral" binary, the big end of each number first |
| `B` | "bare" binary, the little end first |

Machine-dependent binary of other kinds may exist. None was met.

Then, right after the `T`, `PS` or `B`:

1. a string: who made it (`: TRANSMIT FILE created by modeller version 3701250`)
2. a string: the schema, see below
3. with a schema in three parts, a 2-byte whole number (`n`)
4. a 4-byte whole number (`d`): how many extra numbers follow each node for the program's own use, nearly always 0
5. the nodes

The lengths of these two strings are 4-byte whole numbers. Strings further on have a length of 1 byte. The characters follow the length directly.

### Values as text

First take out every line break, since one can come anywhere, even inside a number.

- **A number** ends with one space, which belongs to it. There can be more spaces before it. That goes for all kinds of number: bytes, pointers and lengths too
- **A real that isn't set** is `?`, with no space after it
- **A vector that isn't set** is a single `?`, not three. The same goes for an interval and a box
- **A character** (`c`) is that character, and **a logical** is `T` or `F`, with nothing after them
- **A string** is its length as a number, with its space, then the characters

So a string `SCH_1300000_13006`, then the number 0, reads `17 SCH_1300000_130060 `. The length is the only thing that tells where the string ends and the number begins.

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

A real that isn't set is −31415800000000.0. A logical is a byte, 1 for true.

A **pointer** is a node's index in 2 bytes when it is small, and 4 when it isn't:

```
r = 2-byte signed number
if r >= 0:  index = r − 1
else:       q = 2-byte signed number
            index = q × 32767 + |r| − 1
```

Index 0 means nothing. Going the other way, an index up to 32766 is written as itself plus 1. A larger one is −(index mod 32767 + 1), then index div 32767. With the big end first, index 5 is `00 06`, and index 100,000 is `f9 5c 00 03`, which is −1700 and 3.

### A node

1. its type, a 2-byte number. **A 1 here ends the transmit**, and a pointer follows it
2. the first time this type appears, in a transmit whose schema has three parts: [how its fields differ](#how-a-type-says-its-layout)
3. if its last field is of variable length, a 4-byte count
4. its index, written as a pointer
5. its fields, in the order of the schema. A field that is an array has its values one after another, with no count. One of variable length has as many as the count in step 3
6. the extra numbers from the header, 4 bytes each, if there are any

Keep the nodes by index. Pointers can lead forward to nodes not read yet, so follow them only when all are read.

Nodes have no length and no names. One field too many or too few throws off everything after it. That makes an unknown layout impossible to skip, but also makes a right one easy to be sure of: a wrong one never reaches the end.

A `POINT` (type 29) with index 9 at (0.01, 0, 0), in a text file: its fields are `node_id:d`, then four pointers, then `pvec:v`.

```
29 9 12 0 7 0 0 .01 0 0 
```

Type 29, index 9, node_id 12, no attributes, owner 7, no next, no previous, then the vector. (If it is the first of its type and the schema has three parts, `255 ` or a description comes between the 29 and the 9.) In binary the same is 2 + 2 + 4 + 4 × 2 + 24 bytes, since each pointer is small.

## Schemas

The schema's name says what layout the nodes have:

- `SCH_3701250_37102_13006`, three parts: written by version 37.01, whose layout is number 37102, and **the file says itself how each type differs from 13006**. Most files are like this
- `SCH_<program's version>_<layout>`, two parts: the file only names its layout, and says nothing more

### How a type says its layout

The first time a type appears, one byte (`u`) stands between its number and the rest of the node:

- **255**: the type is as in 13006
- otherwise, for a **type that 13006 has**, that byte is a count of fields. Letters follow, single characters, one for each step through the base's fields:

| Letter | Means |
| --- | --- |
| `C` | keep the next field |
| `D` | drop it |
| `I`, `A` | put in a new field here, described after the letter |
| `Z` | the end |

  Whether the last field is of variable length stays as it is in the base.

- for a **type that 13006 doesn't have**, the byte is how many fields it has. The type's name and a description follow, two strings, and then the fields. It is of variable length if its last field is

A field is described by:

1. its name, a string
2. a 2-byte number. Not 0 for a pointer (it is the type of node it points to)
3. how many elements, written as a pointer is: 0 for a single value, 1 for variable length, or the size of the array
4. for variable length only, one more byte
5. for anything but a pointer, its type letter, as a string of length 1

The layout holds for the rest of the transmit.

### Files that only name their version

For these a reader needs the layout beforehand. unc has 13006 and a list of what changed. That was put together from files, and holds as far as they read to their end with it. It covers the nodes that files were seen to have, not every type there is.

[The list of nodes](parasolid-schema.md#what-changed-between-versions) has the exact fields for each of these. In short:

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

### From faces to bodies

unc starts from the faces. For each `FACE`: its `shell`, or if it has none its `front_shell`. Then that shell's `body`, or if it has none its `region`'s `body`.

A **region** has a `type` of `S` where it is solid. Parasolid gives a face two sides, so a face has a `shell` behind it and a `front_shell` before it. If the front one's region is solid and the other's isn't, the solid is on the side that the face's normal points to, and the face is **turned**: its outside is the other way. A sheet has no solid region.

A face's `sense` (`+` or `-`) says whether its normal is its surface's or the reverse, and the surface has a `sense` of its own. All three count: the outside is against the surface's formula if an odd number of these hold: the face's sense is `-`, the surface's sense is `-`, the face is turned.

### A face's loops

1. the face's `loop`, then each loop's `next`
2. from a loop's `halfedge`, each fin's `forward`, until back at the first
3. a fin's `edge`, taken along the edge if the fin's `sense` is `+`, and against it if `-`

A **loop** runs with its face on the left, seen from the side the face's normal points to. For a turned face, reverse the order of the fins and each one's direction.

### An edge

An edge's `halfedge` is one of its fins, and that one's `other` is the next fin round the edge. The `vertex` of a fin is the one at its forward end. So with the fin F of the edge:

- if F's sense is `+`, the edge ends at F's vertex and starts at F.other's
- if it is `-`, the edge starts at F's vertex and ends at F.other's

A vertex's `point` leads to a `POINT`, and that one's `pvec` is where it is.

- The edge goes along its `curve` when the curve's `sense` is `+`, and against it when `-`.
- An edge with **no vertices** is closed, and goes once round from its curve's start.
- A **tolerant edge** has a `tolerance` and no curve. Its fins have one each, usually an `SP_CURVE` in the parameters of their own face. They agree only to within the tolerance. Each runs its own fin's way: so it goes with the edge if that fin has the same sense as the edge's own `halfedge`. unc uses the first that it can read.
- An edge with no fin in any loop belongs to a **wire**, and its `owner` is the body. unc shows a body with only such edges as a sketch.

Parasolid's own precision is 1e-8 m, and points closer than that are the same.

## Curves

The names in `code` are fields in [the list of nodes](parasolid-schema.md). Lengths are in metres. y is always `normal` × `x_axis`, or for a surface `axis` × `x_axis`.

| Node | The point at t |
| --- | --- |
| `LINE` | `pvec` + t `direction` |
| `CIRCLE` | `centre` + `radius` (`x_axis` cos t + y sin t) |
| `ELLIPSE` | `centre` + `major_radius` `x_axis` cos t + `minor_radius` y sin t |
| `B_CURVE` | a B-spline, see below |
| `TRIMMED_CURVE` | part of `basis_curve`, from `point_1` at `parm_1` to `point_2` at `parm_2`. It runs backwards if `parm_1` is the larger, which is so where the curve under it is reversed |
| `SP_CURVE` | S(u(t), v(t)): `b_curve` is a B-spline of two coordinates, the parameters of `surface` |
| `INTERSECTION` | where two surfaces cross. No formula |

**Taking an edge's part of a curve.** Find the parameters of its two vertices: with `atan2` for a circle or an ellipse, and by search for a B-spline (400 samples or more, then narrowing in on the nearest). Going the curve's way from the first to the second, add 2π, or a closed B-spline's whole range, if the second is smaller. The other way round for an edge that goes against its curve. If both vertices are the same one it is the whole way round.

For a `TRIMMED_CURVE`, whether the edge runs from `point_1` to `point_2` or back shows best from which of them its first vertex is nearer to. Add up the distances both ways, and if they differ by less than 1e-9 m go by the senses. The trimmed curve's own `sense` isn't used where `parm_1` and `parm_2` differ.

Use `parm_1` and `parm_2` only for which is larger. Where the curve is an `INTERSECTION` they don't count along the chart's points in a way that was worked out. Find the two ends on the chart by place instead, as [below](#intersections).

### B-splines

A `B_CURVE` has a `nurbs`, a `NURBS_CURVE`:

- `degree`, and `n_vertices` control points of `vertex_dim` numbers each, in the `vertices` of its `bspline_vertices`
- `n_knots` different knots, in the `knots` of its `knots`, and how often each is repeated, in the `mult` of its `knot_mult`. Expand them, and there must be `n_vertices` + `degree` + 1
- `rational`: the last number of each point is its weight, and the others are **already multiplied by it**. Divide them by it

So `vertex_dim` is 3 for a plain curve in space and 4 for a rational one, and 2 or 3 for the curve of an `SP_CURVE`.

A `B_SURFACE` has a `NURBS_SURF` with the same in two directions: `u_degree`, `v_degree`, `n_u_vertices`, `n_v_vertices`, `u_knots`, `v_knots`, `u_knot_mult`, `v_knot_mult`. The points go **v fastest**: point (i, j) is number i × `n_v_vertices` + j.

[The formula](exact-shapes.md#b-splines) for a point is on another page.

### Intersections

An `INTERSECTION` has its two surfaces in `surface` and a `CHART` in `chart`, whose `hvec` has points along the curve, in order. They can be far apart however much it bends between them. `start` and `end` are `LIMIT` nodes. unc doesn't need them.

unc puts more points between. For two neighbours a and b, take the plane half way between them and square to b − a. Start at the middle, and repeat up to 12 times: with f and g the distances from the two surfaces, n and m their normals there and h the distance from that plane, step to where all three are zero:

```
d = (b − a) / |b − a|          c = m × d          w = n · c
p = p − (f c + g (d × n) + h (n × m)) / w
```

Stop when |f| and |g| are under 1e-10. Give up if |w| is under 0.001: the surfaces only touch there, don't pin the curve down across it, and the chart is all there is. Then do the same between a and the new point and between it and b, until the piece is under 7.5° of bend and 0.02 mm off, six deep at most.

Two more tests keep it on the right curve. Before all this, every point of the chart must be within 1e-6 m of both surfaces, or they were misread. And a new point must be within 0.6 of |b − a| of the middle.

The distance from a plane, a cylinder, a cone, a sphere or a torus has a formula, and an offset's is that of the surface under it less the offset. For the others:

- **a B-spline, swept or spun surface**: find the nearest point q on it, as for [a B-spline's (u, v)](exact-shapes.md#finding-u-v-on-a-b-spline-surface). The distance is (p − q) · n, with n = Su × Sv made a unit vector
- **a `BLEND_BOUND`** is a line on the *other* of the curve's two surfaces, and has no distance of its own. It leads through `blend` to a `BLENDED_EDGE`, whose `surface` names the two that the ball of radius r rolls on. One is the curve's other surface, A. Call the second one B. The ball's centre is r from A straight above p, and must be r from B as well. So the distance to use is B(p ± r · n_A(p)) ∓ r, with B( ) the distance from B and n_A the normal of A at p. Which signs hold isn't written. Try all four pairs, and take the one that gives under 1e-6 m at every point of the chart

unc uses the last two only for writing exact shapes. For drawing it takes the chart as it is where a surface has no formula.

**An edge's part of the chart.** Place each vertex on the chart: the nearest piece, and how far along it, as one number (3.25 is a quarter of the way from point 3 to point 4). The edge takes the vertices themselves and the chart's points between those two numbers.

- where the chart's two ends are one point (to 1e-7 m), the curve is closed. It then goes the curve's way, or against it if the senses say so, and over the chart's end if it has to: add the number of pieces to the smaller of the two
- an edge that starts and ends at one vertex goes the whole way round, even if the chart's ends are up to 1e-4 m apart
- any other goes from the one number to the other

## Surfaces

| Node | The point at (u, v) |
| --- | --- |
| `PLANE` | `pvec` + u `x_axis` + v y |
| `CYLINDER` | `pvec` + v `axis` + `radius` (`x_axis` cos u + y sin u) |
| `CONE` | `pvec` + v `axis` + (`radius` + v · `sin_half_angle` / `cos_half_angle`)(`x_axis` cos u + y sin u) |
| `SPHERE` | `centre` + `radius` (cos v (`x_axis` cos u + y sin u) + sin v `axis`) |
| `TORUS` | `centre` + (`major_radius` + `minor_radius` cos v)(`x_axis` cos u + y sin u) + `minor_radius` sin v `axis` |
| `B_SURFACE` | a B-spline, as above |
| `SWEPT_SURF` | C(u) + v `sweep`, with C the curve in `section` |
| `SPUN_SURF` | the curve in `profile` at u, turned by v about `axis` through `base` |
| `OFFSET_SURF` | the surface in `surface`, moved by `offset` along its normal |
| `BLENDED_EDGE` | a ball rolled along `spine`, touching the two in `surface`: a fillet |
| `BLEND_BOUND` | where such a ball touches one of its surfaces. It only bounds blends, and is no face's own |

These parameters matter, and not only the shapes, because an `SP_CURVE` is written in them.

- **`CONE`**: the radius can be 0. It is then given from its tip.
- **`TORUS`**: the major radius can be smaller than the minor, or negative. The tube then crosses the axis (an "apple" or a "lemon"), at the angles v where cos v = −major / minor. A face ends at such a point as at a pole, and only one of the two parts is meant.
- **`SPUN_SURF`**: only the part of the profile from `start_param` to `end_param` is turned, if those are set and lead to `start` and `end`. A circle through the axis goes half way round.
- **`OFFSET_SURF`**: the distance counts along the surface's normal **with its sense**: if the surface under it has the sense `-`, it is −`offset`. The normal is Pu × Pv. An offset of a plane, cylinder, cone, sphere or torus is another of its kind, and is turned into that: the point moved along the normal, or `radius` or `minor_radius` plus the distance, or for a cone `radius` plus the distance over `cos_half_angle`. For any other, unc also tries the distance the other way, and takes the one that the face's edges lie on.

**A `BLENDED_EDGE` is worked out, not read.** The size of `range[0]` is the ball's radius, and `spine` is the curve that its centre follows. The surface is a tube round the spine ([how](exact-shapes.md#swept-spun-and-rolled-surfaces)), and the face is the part of the way round that its edges are on: put the angles of all its boundary points in order, and the widest gap between two is what is left out. **The rule with the three senses doesn't hold for these.** Which way such a face looks comes from its loops alone, as that page says. All of this is right for a ball of constant radius.

[From exact shapes to triangles](exact-shapes.md) says how a face is made of a surface and its loops.

## Names, colours and density

Programs attach these as attributes. For each `ATTRIBUTE` node:

1. `owner` is the node it belongs to: a body, a face, an instance
2. `definition` leads to an `ATTRIB_DEF`, its `identifier` to an `ATT_DEF_ID`, and the `string` of that is the kind of attribute
3. `fields` are pointers to nodes with `values`: `REAL_VALUES`, `CHAR_VALUES`, `UNICODE_VALUES` and so on. Take the first that isn't 0

The names under `SDL/` are Siemens' own, and most programs use them.

| Definition | Holds |
| --- | --- |
| `SDL/TYSA_COLOUR_2`, `SDL/TYSA_COLOUR` | red, green and blue from 0 to 1, on a face or a body. The first wins where both are there |
| `SDL/TYSA_DENSITY` | kg/m³ |
| `SDL/TYSA_TRANSLUCENCY`, `SDL/TYSA_TRANSLUCENCY_2` | how clear it is. Some programs write 0 to 1 and others 0 to 100 |
| `SDL/TYSA_UNAME`, `SDL/TYSA_NAME` | a name, in UTF-16 or in bytes |
| `ATTRIB_XPARASOLID_NAME`, `SWIMPLICITBODYNAME_ID`, `AdamsObjectName` | names by other programs |

unc prefers the names in the order given.

## Assemblies

An `ASSEMBLY` has `INSTANCE` nodes, each with a `part` (a body or another assembly) and a `TRANSFORM`. A point goes to x′ = (R x + t) · s, with `rotation_matrix` as R, row by row, `translation_vector` as t in metres and `scale` as s, last and on both. No transform means no move. `assembly` is the assembly that the instance is in. An assembly or body that no instance places is at the top.

Programs put a number on an instance's name: Inventor ends it with `:3`, Onshape with ` <3>`.

## Deltas

SolidWorks keeps a part's history as a second transmit beside the first. It has the same header and node layouts, but isn't a plain list of nodes. It is a run of these, up to a type of 1 and a pointer:

- a `PARTITION` node (type 3), whose `current_pmark` is the mark that the first transmit stands at
- `PMARK` nodes (type 4). Each has a `preceding`, the mark before it

Each is written as a node is: its type, its layout the first time, its index, its fields.

After a `PMARK` whose `preceding` isn't 0 come the changes that lead **back** to that one, before the next `PMARK`:

1. nodes to add, one after another as in any transmit, up to a type of 1 and a pointer
2. nodes to remove: a pointer and a 2-byte number each, up to a pointer of 0, which has no number after it
3. a 4-byte number
4. nodes to put back as they were, up to a type of 1 and a pointer

Two things are different inside the changes, parts 1 and 4: **a pointer field has one more byte after it**, and a point of type `h` has 11 doubles, of which the first three are the position. A node's own index and the pointers of part 2 have no such byte.

To go back one mark, add the nodes of part 1, take out those of part 2, and set those of part 4 over what is there.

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
