# Fusion's exact shapes: `.smb` and `.smbh`

The files in `Breps.BlobParts/` of [a Fusion design](fusion.md) hold every body's exact shape, hidden ones included. They are written by Autodesk ShapeManager (ASM), a modelling kernel that descends from ACIS, in what ACIS calls SAB, its binary save format. Neither is published in full. The text form, SAT, is described well enough in public to know the names and the order of the common records, and SAB has the same records with tagged values. The names below are written in the files themselves.

A `.smb` holds bodies as they were saved. A `.smbh` also holds the kernel's undo history, and that is what makes rolling back possible. A component has its own file, or several.

`crates/fusion` reads both.

## The file

Everything is little-endian. Fifteen bytes of ASCII come first:

- `ASM BinaryFile4`: whole numbers and pointers take 4 bytes. By far the most common
- `ASM BinaryFile8`: they take 8

Then four whole numbers of that width, signed, so records start at byte 31 or 47:

1. the version of the format, such as 22500, 22700 or 23200
2. zero
3. a count of entities, which can't be relied on
4. flags. 2 is usual in a `.smb` and 3 in a `.smbh`, with 4 and 6 in some older `.smb` files. The low bit seems to mean that there is a history (inferred)

After that come tagged values: the program (`Autodesk Neutron`), the kernel (`ASM 232.5.0.65535` and the system it ran on), a date, a number, and two tolerances, 1e-6 and 1e-10. The number has been 10 in a `.smb` and 50 or 80 in a `.smbh`. What it means isn't known. In SAT the value there is a scale, but here the shapes are in centimetres whatever it says.

Both widths have been met from the same version of the kernel, so the width says nothing about age.

## Values

Each value is a tag byte and then its data. *W* is the width from the header, 4 or 8 bytes.

| Tag | Bytes after it | Data |
| --- | --- | --- |
| `02` | 1 | a small number |
| `03` | 2 | `i16` |
| `04` | W | a whole number, signed |
| `05` | 4 | float |
| `06` | 8 | double |
| `07` | 1 + n | text, after a one-byte length n |
| `08` | 2 + n | text, after a `u16` length |
| `09`, `12` | 4 + n | text, after a `u32` length |
| `0a` | 0 | true |
| `0b` | 0 | false |
| `0c` | W | a pointer: the number of a record, or −1 for none |
| `0d` | 1 + n | a name, after a one-byte length |
| `0e` | 1 + n | the first part of a name that has more than one |
| `0f`, `10` | 0 | opens and closes a definition inside the record |
| `11` | 0 | ends the record |
| `13` | 24 | a position, three doubles |
| `14` | 24 | a vector, three doubles |
| `15` | W | a whole number that picks from a list |
| `16` | 16 | two doubles |

No other tag has been met, in hundreds of files. There are no lengths, so a reader that meets one it doesn't know can't go on past it. Keep the records read until then.

`true` and `false` often stand for one of a pair, such as "forward" and "reversed", and which is which is easy to get wrong: `0a` on an edge means reversed.

## Records

A record's name comes first, most specific part first: an `0e` part or two, then a `0d`. Join them with hyphens. A made-up plane, in a file with 4-byte numbers:

```
0e 05 "plane"  0d 07 "surface"           the name: plane-surface
0c ff ff ff ff                           a pointer to nothing: no attributes
04 ff ff ff ff                           a whole number
0c ff ff ff ff                           a pointer to nothing
13 (three doubles)                       a point
14 (three doubles)                       the normal
14 (three doubles)                       the u direction
0b 0b 0b 0b 0b                           flags
11                                       the end
```

What stands between the parts that matter varies with the version. So don't read a record by position. Split its values by kind, in order, **stopping at the first `0f`**: its pointers, its doubles, its vectors (`13` and `14` together), its trues and falses. The tables below say, for example, "pointer 3", counting from 0 among the pointers.

Records are numbered from 0 in the order they stand, and pointers use those numbers. The first is `asmheader`. (With a history, [some don't count](#the-history).)

### `ref`

A definition (between `0f` and `10`) that was written once already isn't written again. In its place is `0f`, the name `ref`, a whole number (`04`) and `10`. The number counts all definitions in the file that aren't themselves a `ref`, in the order they **open**, with nested ones included. Counting only the outer ones, or in the order they close, gives a wrong shape for some faces and no error.

To undo it: go through the whole file once and note where every `0f` is that isn't followed by the name `ref`. Number n is the n-th of those, from 0. Then put a copy of everything from that `0f` to its own `10` where the `ref` stood. A copy can have a `ref` in it, so do the same inside it. Count those in the old copies of a history too.

### From a body to a point

Pointers are counted from 0. That holds across versions better than counting all values, since newer versions add numbers in between.

| Record | Pointers |
| --- | --- |
| `body` | 2 first lump, 4 transform |
| `lump` | 2 next lump, 3 first shell |
| `shell` | 2 next shell, 4 first face |
| `face` | 0 first attribute, 2 next face, 3 first loop, 6 surface |
| `loop` | 2 next loop, 3 first coedge |
| `coedge` | 2 next coedge round the loop, 5 edge |
| `edge` | 2 start vertex, 3 end vertex, 5 curve |
| `vertex` | 3 point |
| any attribute | 1 next attribute |

Lists end at −1, except the coedges of a loop, which come round to the first.

| Record | Other values |
| --- | --- |
| `body` | the first whole number among its first six values is the number that the [design segment](fusion-design.md#which-shape-is-whose) knows it by |
| `face` | the first true or false: true means that it faces against its surface's own normal |
| `coedge` | the first true or false: true means that it runs against its edge |
| `edge` | doubles 0 and 1: where on its curve it starts and ends. The first true or false: true means that it runs against its curve |
| `point` | vector 0: where it is |
| `transform` | vectors 0, 1, 2: the rows of a matrix, 3: a translation. Double 0: a scale |

A transform takes a point p to (p.x · row 0 + p.y · row 1 + p.z · row 2) · scale + translation. It applies to the whole body. Without one the body is in place.

**Following a loop:** start at its first coedge. Take the points of each coedge's edge from start to end, or from end to start if the coedge is reversed, and go on to the next coedge until back at the first. Drop a point that is within 1e-7 of the last one.

**An edge's part of its curve.** The two doubles are the parameters at the start and the end vertex, and which sign they have depends on two flags:

| The edge's flag | An `intcurve`'s own flag | The curve runs |
| --- | --- | --- |
| false | false | from d₀ to d₁ |
| true | true | from d₀ to d₁ |
| true | false | from −d₀ to −d₁ |
| false | true | from −d₀ to −d₁ |

For an `ellipse-curve` only the edge's flag counts. That held for every one of some 36,000 edges it was tried on. unc doesn't read the second flag and tries instead, which gives the same: work out the curve at both ends and check that they come within 5% of the edge's length of its vertices, first as written, then negated, then swapped if the edge is reversed. The check is worth keeping either way. (A whole or half circle fits both ways, and there the flag decides.) If the start and the end are the same vertex and both parameters are equal, the edge goes all the way round, 2π.

An edge with no curve (−1), and one whose curve is a `straight-curve`, is a straight line between its vertices. If they are the same vertex it is a single point, such as the tip of a cone.

Tolerant edges and vertices, which the kernel makes when shapes don't quite meet, are `tedge-edge`, `tcoedge-coedge` and `tvertex-vertex`. They read as the plain ones do, with extra values after.

### Attributes

Most are of no use for drawing. One is needed for colours. From a face's first attribute follow pointer 1 to the next, until one has as its first text `NEUTRON_Material_attrib_def`. Its second text is an id: a GUID of 36 characters in lower case. The [design segment](fusion-design.md#a-faces-appearance-from-its-exact-shape) says which appearance that is. The record is called `ATTRIB_CUSTOM-attrib`.

## Surfaces

| Record | Vectors, in order | Doubles, in order |
| --- | --- | --- |
| `plane-surface` | a point, the normal, the u direction | |
| `cone-surface` | the centre, the axis, the major radius as a vector | the ratio of the two radii, the sine and the cosine of the half angle |
| `sphere-surface` | the centre, the u direction, the pole | the radius |
| `torus-surface` | the centre, the axis, the u direction | the major and the minor radius |
| `spline-surface` | a definition of one of the kinds below | |

A cone's radius at its centre is the length of the major radius vector, and changes by sine / cosine for each centimetre along the axis. A sine of 0 is a cylinder. unc takes every cone for a round one. The cosine can be negative. The slope is still sine / cosine, but the surface's own normal then points **inwards**, towards the axis, and the face's flag is about that normal.

A sphere's radius, or a torus's minor radius, can be negative. The surface's own normal then points inwards. So on a sphere or a torus the outside is where the radius points if it is positive and the face isn't reversed, or if it is negative and the face is. That decides which of the two parts a loop cuts off is the face, and which way a whole one looks.

[From exact shapes to triangles](exact-shapes.md) has the formulas for all of these.

### Spline surfaces

Whatever the definition's kind, it nearly always has a B-spline of the surface written directly inside it, as `nubs` or, when it has weights, `nurbs`. That is what unc reads, so most kinds need no code of their own. "Directly" means inside the outermost `0f` … `10` only: one more level in are the curves and surfaces that it was made from, with splines of their own. The names `nubs` and `nurbs` are `0d` values. A curve's spline can stand there too, and is told apart by the fourth value after the name: a whole number (`04` or `15`) for a surface, and a double, its first knot, for a curve.

After `nubs` or `nurbs`:

1. the degree in u and in v, two values
2. in a `nurbs`, usually one more value here that says which way its weights vary. It is there if the ninth value after the name isn't a double. (Without it, the ninth is the first knot)
3. four values: how the surface closes each way, and where it pinches to a point
4. how many different knots there are in u, and in v
5. each knot in u, a double, and how often it is repeated, a whole number. Then the same in v. **The first and the last are one short**, as in SAT, so one has to be added to both
6. the control points as separate doubles, x, y, z, and in a `nurbs` the weight. For each v, all of u

There are knots (repeats counted) less degree less one control points each way. The points aren't multiplied by their weights.

A flat square as a made-up example. Its knots are 0 and 1, each written with 1 and meaning 2:

```
nubs  1 1  0 0 0 0  2 2   0.0 1  1.0 1   0.0 1  1.0 1
      0 0 0   1 0 0   0 1 0   1 1 0
```

| Definition | Is |
| --- | --- |
| `exact_spl_sur` | a B-spline as such |
| `rb_blend_spl_sur` | a fillet |
| `srf_srf_v_bl_spl_sur` | a fillet of varying radius |
| `sweep_sur`, `loft_spl_sur`, `sum_spl_sur` | a sweep, a loft, a surface made by moving one curve along another |
| `defm_spl_sur` | a deformed surface |
| `cyl_spl_sur` | an extruded curve |
| `helix_spl_line`, `helix_spl_circ` | a straight line, or a circle, carried along a helix |
| `VBL_SURF` | the patch where several fillets meet |

Three sometimes have no B-spline to read:

- **`cyl_spl_sur`** is a curve C moved along a direction D: C(u) + v D. In it stand the curve (`intcurve`, with a definition of its own), the curve's range, D as the first vector at this level, a point, and then four doubles: the surface's range in u and its range in v. unc reads the curve's `nubs` or `nurbs`, one level in, and makes a B-spline surface that is straight in v: each control point P becomes P + v₀ D and P + v₁ D.
- **`helix_spl_line`** is a thread's flank. It is written like a [helix](#a-helix), with one more vector at the end, the line's direction as three numbers: outwards and round in radii, and along the axis in centimetres. The first two doubles before the vectors are the range along the line. unc works this one out directly where the line has no part that goes round. [The formula](exact-shapes.md#a-line-along-a-helix) is on the other page.
- **`helix_spl_circ`** isn't evaluated, and neither is **`VBL_SURF`**, which only says what is round it. Such a face is filled in from its edges, which is close but not exact.

## Curves

| Record | Its values |
| --- | --- |
| `straight-curve` | vectors: a point and a direction |
| `ellipse-curve` | vectors: the centre, the normal, the major radius. Double 0: the ratio. A ratio of 1 is a circle |
| `intcurve-curve` | a definition, nearly always with a `nubs` or `nurbs` inside. The first one anywhere in the record is the curve. Its first true or false: true means that it runs against that spline, so its parameter is the spline's negated |

After a curve's `nubs` or `nurbs`:

1. the degree
2. how it closes
3. how many different knots
4. each knot and how often it is repeated, again one short at both ends
5. the control points: x, y, z and in a `nurbs` the weight

A straight line from 0 to (5, 0, 0) is `nubs 1 0 2  0.0 1  1.0 1  0 0 0  5 0 0`.

Kinds of `intcurve` met: `exact_int_cur`, `int_int_cur` (where two surfaces cross), `par_int_cur` (a curve in a surface's parameters), `off_int_cur`, `offset_int_cur`, `blend_int_cur`, `spring_int_cur`, `proj_int_cur`, `defm_int_cur`, and `helix_int_cur`. `exp_par_cur` is a curve in the two parameters of a surface, and isn't used.

### A helix

`helix_int_cur` has no B-spline. Inside its definition stand:

1. its ranges, as doubles
2. four vectors: the centre C, the major radius A, the minor radius B, the pitch P (how far it goes in one turn, as a vector)
3. a double: the taper, how much of itself the radius grows by each turn
4. a vector: the axis

The point at angle t is

```
C + (A cos t + B sin t) · (1 + taper · t/2π) + P · t/2π
```

unc reads round ones that rise along their axis, which is every thread and coil met so far.

## Making a face from its loops

[From exact shapes to triangles](exact-shapes.md) has it in full. What is particular to these files:

- **A loop runs anticlockwise about the outward normal, holes clockwise.** It is the surest thing to go by. unc takes the normal of the loop itself, as the sum of the cross products round it (Newell's method), and turns the surface to agree
- **The flags say it too**, once all of them are read. On a plane, a cone, a sphere or a torus the outside is the surface's own normal, turned round if the face's first flag is true, with the exceptions above for a negative cosine or radius. On a spline surface the first true or false of the `spline-surface` record counts as well: the outside is Su × Sv (the slopes in u and v of the B-spline in it) if neither flag is true, and the other way if just one is. Both true hasn't been met. This held for all but 3 of some 6,600 spline faces. Where it and the loop disagree, believe the loop
- on a sphere or a torus the face's flag and the sign of the radius do say it, as [above](#surfaces), and are needed
- a whole sphere or torus has no loop at all
- a face right round a cylinder can have a seam, an edge it uses twice, or two loops and no seam
- a boundary that isn't on its surface to within 0.01 mm means that the surface was misread, and is worth checking for

## The history

In a `.smbh`, the design as saved comes first, as in a `.smb`. Then:

1. one record that has the name `history_stream` somewhere in it. `Begin-of-ASM-History-Data` stands before that
2. `delta_state` records, one for each step the kernel took
3. a marker whose name begins `End-of-ASM-History`, and old copies of records, up to the end of the file

### Numbering

**The numbering skips the history's own records.** Pointers count neither the `history_stream` record nor the `delta_state` records. With H the place of `history_stream` among all records, counted from 0, and D the number of `delta_state` records:

- a number below H is the record at that place
- a number n from H on is the record at n + 1 + D

The first old copy, number H, shares its record with the end marker. The marker's name and the copy's name follow each other there, two `0d` values in a row. Drop everything before the second.

### A `delta_state`

Its first value after the name is the state's number, a whole number. From the thirteenth value on, the name counted as the first, look for groups of three: a whole number (`04`, always 1 where it was looked at), a pointer *old* and a pointer *new*. A few other whole numbers stand between the groups. So at each value: if it is a whole number with two pointers after it, take the three and go on past them. If not, go on by one.

| Old | New | Means |
| --- | --- | --- |
| set | set | the entity *new* was changed, and *old* is a copy of it as it was **before** this state |
| −1 | set | *new* was made in this state |
| set | −1 | *old* was removed in this state |

An entity keeps its number for life. The latest version is at that number, and copies are of what it used to be.

### The design after state n

For any number k that a pointer has:

1. if k is an old copy of something, take what it is a copy of instead, and again if that is a copy too
2. if it was made in a state later than n, or removed in state n or before, it isn't there: the pointer is −1
3. among the copies of it made in states **later** than n, take the one from the earliest of them. If there is none, the current record is right

Do this for every pointer as it is followed. The bodies of state n are the `body` records that are entities of their own (not copies) and are there at n.

Say an edge has number 40, was made in state 2, and was changed in states 5 and 9, which kept copies 310 and 455. After state 4 it is what record 310 says. After state 6 it is record 455, and after state 9 it is record 40.

**A state's number is the number of the [timeline step](fusion-design.md#the-timeline) that made it.** That one fact ties the two together. The kernel can merge states, and then a step has none of its own. The best answer for such a step is the last state before it.

A file set with only `.smb` files has no history: the design was made without one, by direct modelling or import (inferred).

Bodies in the file that no longer count have to be left out. A state also has the bodies steps used as tools, which Fusion doesn't show.

## How this was worked out

- The magic and the plain names in the file say what it is, and public descriptions of SAT say what to expect.
- The tags follow from one rule: every record must end in `11` exactly where the next one starts. A wrong length for any tag shows at once.
- Pointer places were found by following them, since the record at the other end says its own name.
- The design segment records each body's area, volume and centre of mass, and the scene has a mesh of each body that was shown. Shapes were checked against both.
- The history was checked by its last state, which comes out as the design as saved, body for body, in every file it was tried on. The states between weren't compared with Fusion's own rollback by numbers. That they follow the timeline is seen from each step doing what its name says.

Dead ends:

- **Taking a `.smbh` for the history of sketches only.** It is the bodies' history.
- **Going by the face's flag alone** for which way a spline face looks. It is right only together with the surface's own flag.
- **Taking the direction of a loop in a spline's own parameters.** They can fold or pinch to a point. The loop's direction in space holds.
- **Treating the patch where fillets meet as a piece of a sphere.** None that was looked at was one.

## What isn't known

- the number after the date in the header, and the flags for certain
- most fields of most records, which are skipped: bounding boxes, tolerances, history pointers, most attributes
- how to work out `helix_spl_circ` and `VBL_SURF` exactly
- helices that aren't round or lean away from their axis
- what the kernel stores for states it merged
