# Fusion's exact shapes: `.smb` and `.smbh`

The files in `Breps.BlobParts/` of [a Fusion design](fusion.md) hold every body's exact shape, hidden ones included. They are written by Autodesk ShapeManager (ASM), a modelling kernel that descends from ACIS, in what ACIS calls SAB, its binary save format. Neither is published in full. The text form, SAT, is described well enough in public to know the names and the order of the common records, and SAB has the same records with tagged values. The names below are written in the files themselves.

A `.smb` holds bodies as they were saved. A `.smbh` also holds the kernel's undo history, and that is what makes rolling back possible. A component has its own file, or several.

`crates/fusion` reads both.

## The file

Fifteen bytes of ASCII come first:

- `ASM BinaryFile4`: whole numbers and pointers take 4 bytes. By far the most common
- `ASM BinaryFile8`: they take 8

Then four whole numbers of that width:

1. the version of the format, such as 22500, 22700 or 23200
2. zero
3. a count of entities, which can't be relied on
4. flags. 2 is usual in a `.smb` and 3 in a `.smbh`, with 4 and 6 in some older `.smb` files. The low bit seems to mean that there is a history (inferred)

After that come tagged values: the program (`Autodesk Neutron`), the kernel (`ASM 232.5.0.65535` and the system it ran on), a date, a number, and two tolerances, 1e-6 and 1e-10. The number has been 10 in a `.smb` and 50 or 80 in a `.smbh`. What it means isn't known. In SAT the value there is a scale, but here the shapes are in centimetres whatever it says.

Both widths have been met from the same version of the kernel, so the width says nothing about age.

## Values

Each value is a tag byte and then its data.

| Tag | Data |
| --- | --- |
| `02` | one byte, a small number |
| `03` | `i16` |
| `04` | a whole number |
| `05` | float |
| `06` | double |
| `07` | text, after a one-byte length |
| `08` | text, after a `u16` length |
| `09`, `12` | text, after a `u32` length |
| `0a` | true |
| `0b` | false |
| `0c` | a pointer: the number of a record, or −1 for none |
| `0d` | a name |
| `0e` | the first part of a name that has more than one |
| `0f`, `10` | opens and closes a definition inside the record |
| `11` | ends the record |
| `13` | a position, three doubles |
| `14` | a vector, three doubles |
| `15` | a whole number that picks from a list |
| `16` | two doubles |

No other tag has been met, in hundreds of files. There are no lengths, so a reader that meets one it doesn't know can't go on past it.

`true` and `false` often stand for one of a pair, such as "forward" and "reversed", and which is which is easy to get wrong: `0a` on an edge means reversed.

## Records

A record's name comes first, most specific part first: an `0e` part or two, then a `0d`. `plane` and `surface` together are a `plane-surface`. Records are numbered from 0 in the order they stand, and pointers use those numbers. The first is `asmheader`.

### `ref`

A definition (between `0f` and `10`) that was written once already isn't written again. In its place is `ref` and a number. The number counts all definitions in the file that aren't themselves a `ref`, in the order they **open**, with nested ones included. Counting only the outer ones, or in the order they close, gives a wrong shape for some faces and no error.

### From a body to a point

These are places among a record's **pointers** only, counted from 0, with everything else passed over. That holds across versions better than counting all values, since newer versions add numbers in between.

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

- A coedge's first true or false says whether it runs against its edge.
- An edge's first two doubles are where on its curve it starts and ends. An edge that is reversed against its curve has them negated.
- An edge with no curve is a single point, such as the tip of a cone.
- A transform has the three rows of its matrix, a translation and a scale.

Tolerant edges and vertices, which the kernel makes when shapes don't quite meet, are `tedge-edge`, `tcoedge-coedge` and `tvertex-vertex`. They read as the plain ones do, with extra values after.

The number that the design segment knows a body by is the first whole number near the start of the body's record.

### Attributes

Most are of no use for drawing. One is needed for colours: an `ATTRIB_CUSTOM-attrib` with the text `NEUTRON_Material_attrib_def`, then an id of 36 characters. The [design segment](fusion-design.md) has that id again, and the first GUID in capitals within 480 bytes of it there is the face's appearance.

## Surfaces

| Record | Its values |
| --- | --- |
| `plane-surface` | a point, the normal, the u direction |
| `cone-surface` | the centre, the axis, the major radius as a vector, then the ratio of the two radii, the sine and the cosine of the half angle. A sine of 0 is a cylinder |
| `sphere-surface` | the centre, the radius, the u direction, the pole |
| `torus-surface` | the centre, the axis, the u direction, the major and the minor radius |
| `spline-surface` | a definition of one of the kinds below |

A sphere's radius, or a torus's minor radius, can be negative. The surface then faces inwards.

### Spline surfaces

Whatever the definition's kind, it nearly always has a B-spline of the surface written directly inside it, as `nubs` or, when it has weights, `nurbs`. That is what unc reads, so most kinds need no code of their own. After `nubs` or `nurbs`:

1. the degree in u and in v
2. in a `nurbs`, sometimes one more value here that says which way its weights vary. Whether it is there shows by whether the first knot is where it should be
3. four values: how the surface closes each way, and where it pinches to a point
4. how many different knots there are in u and in v
5. each knot in u and how often it is repeated, then the same in v. **The first and the last are one short**, as in SAT, so one has to be added to both
6. the control points, u fastest, each with its weight in a `nurbs`

There are knots less degree less one control points each way.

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

- **`cyl_spl_sur`** has its curve, the curve's range, the direction, a point, and the surface's ranges in u and v. unc makes the B-spline itself: the curve in one direction, straight in the other.
- **`helix_spl_line`** is a thread's flank. It is written like a [helix](#a-helix), then the line's direction as three numbers: outwards and round in radii, and along the axis in centimetres. unc works this one out directly where the line has no part that goes round.
- **`helix_spl_circ`** isn't evaluated, and neither is **`VBL_SURF`**, which only says what is round it. Such a face is filled in from its edges, which is close but not exact.

## Curves

| Record | Its values |
| --- | --- |
| `straight-curve` | a point and a direction |
| `ellipse-curve` | the centre, the normal, the major radius as a vector, the ratio. A ratio of 1 is a circle |
| `intcurve-curve` | a definition, nearly always with a `nubs` or `nurbs` inside |

A curve's `nubs` has the degree, how it closes, how many different knots, the knots with their repeats (again one short at both ends), and the control points.

Kinds of `intcurve` met: `exact_int_cur`, `int_int_cur` (where two surfaces cross), `par_int_cur` (a curve in a surface's parameters), `off_int_cur`, `offset_int_cur`, `blend_int_cur`, `spring_int_cur`, `proj_int_cur`, `defm_int_cur`, and `helix_int_cur`. `exp_par_cur` is a curve in the two parameters of a surface, and isn't used.

### A helix

`helix_int_cur` has no B-spline. It has the ranges, then the centre, the major and minor radius as vectors, the pitch as a vector, the taper as a number, and the axis. A point at angle *t* is the centre, plus the radius vectors turned by *t*, plus the pitch times *t* / 2π, with the radius growing by the taper. unc reads round ones that rise along their axis, which is every thread and coil met so far.

## Making a face from its loops

**A loop runs anticlockwise about the outward normal, holes clockwise.** This is the only thing found that always says which way a face looks. The flags on the face and the spline don't predict it, on splines above all. unc takes the normal of the loop itself, as the sum of the cross products round it (Newell's method), and turns the surface to agree.

A few more:

- a whole sphere or torus has no loop at all
- a face right round a cylinder can have a seam, an edge it uses twice, or two loops and no seam
- a boundary that isn't on its surface to within 0.01 mm means that the surface was misread, and is worth checking for

## The history

In a `.smbh`, the record with the name `history_stream` ends the design as saved. `delta_state` records follow, one for each step the kernel took, and after them old copies of records.

A `delta_state` has its number right after its name. From the thirteenth value on, the name counted, it has groups of three: a whole number, a pointer to an old record and a pointer to a new one.

| Old | New | Means |
| --- | --- | --- |
| set | set | the entity at "new" was changed, and "old" is a copy of it as it was **before** this state |
| −1 | set | it was made in this state |
| set | −1 | it was removed in this state |

An entity keeps its number for life. The latest version is at that number, and copies are of what it used to be.

**The numbering skips the history's own records.** Pointers count neither the `history_stream` record nor the `delta_state` records, so the first old copy has the number after the last ordinary record. The history sits between two markers, `Begin-of-ASM-History-Data` and one that begins `End-of-ASM-History`. The first copy shares its record with the second marker, and anything before its own name has to be dropped.

So, to find an entity as it was after state *n*: among the copies made in states later than *n*, take the one from the earliest. If there is none, the current record is right. It didn't exist yet if it was made later than *n*, and is gone if it was removed by *n*. The bodies of state *n* are the `body` records that exist then.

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
- **Trusting the sense flags** for which way a face looks.
- **Taking the direction of a loop in a spline's own parameters.** They can fold or pinch to a point. The loop's direction in space holds.
- **Treating the patch where fillets meet as a piece of a sphere.** None that was looked at was one.

## What isn't known

- the number after the date in the header, and the flags for certain
- most fields of most records, which are skipped: bounding boxes, tolerances, history pointers, most attributes
- how to work out `helix_spl_circ` and `VBL_SURF` exactly
- helices that aren't round or lean away from their axis
- what the kernel stores for states it merged
