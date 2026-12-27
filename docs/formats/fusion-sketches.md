# What a Fusion sketch is made of

The [scene](fusion.md#sketch-curves) says what a sketch looks like. The [design segment](fusion-design.md) says what it is made from: its points and curves, the constraints that tie them together, and its dimensions. Its layout isn't published. Of all this, unc only reads [which step a parameter belongs to](#parameters) so far.

Start with [the directory](fusion-design.md#the-directory) in `MetaStream.dat`. It gives every record's place and its class as a GUID, and with those nothing here has to be searched for.

What is stated plainly held in every design tried, and guesses are called that. What was checked, and how, is [at the end](#how-this-was-worked-out).

## Common parts

Offsets are from the record's tag. Lengths are in centimetres and angles in radians. Places are in the sketch's own coordinates, where z is 0 unless it is a 3D sketch.

**A link** to another record is a byte of 1, the `u64` id and two bytes of zero, 11 in all. A link to nothing is a single byte of 0. If the first of those two bytes is a 1, it is a [longer link into another design](fusion-joints.md#parts-in-linked-designs).

**A list** is a `u32` count and that many links.

**A numbered list** is the same with a `u32` after each link, 15 bytes for each. The number is one that the linked record gives out: no two records that link to the same thing have the same one. It isn't needed for reading.

**Attributes** are a byte of 1, a `u32` count, and for each a name, a type and a value. Name and type are a `u32` length and ASCII. For the type `IntrinsicMetaTypeuint64` the value is a `u64`, and for `IntrinsicMetaTypeHString` a `u32` count of characters and UTF-16. Older files have a count of 0. As these vary in length, what follows them has to be read in order.

## The classes

| Class GUID | What |
| --- | --- |
| `8DA771B7-52ED-42FC-94E2-2353FE141373` | the sketch as a step in the timeline, with its name |
| `44A64366-4BD3-4B24-881A-F94C206E8F2D` | the sketch itself |
| `37AD519C-AFB3-4CE2-9E6D-E3269FC6CDB9` | its second record, with its placement and all that is in it |
| `C2CEDAE7-1716-47C1-B7B1-07B70081D0FB` | a point |
| `DCA267ED-D615-4934-B64F-AD805E8003E2` | a line |
| `F0130424-8B7E-4092-93C9-1CA807482534` | an arc or a circle |
| `FF23079A-D99C-47AB-940E-2F4E18F022AB` | an ellipse |
| `D82E012F-6DDD-4AED-BDE1-C0F7F9100B9B` | a spline. Its shape is in its second record, `EE518F9E-9CC3-4424-9CAB-2B92426E5312` |
| `AE42BAB6-643F-4169-A33C-529C8E0A4D84`, `58751243-FEA8-41E6-BBC9-37960EB8164B` | kinds of line, with one more link before the start point |
| `E0618268-3A06-450E-9E94-7CF4C2E66802` | text |
| `00D157C2-2332-4BD5-BB53-048C4081D1C3`, `16DEFC4D-1816-4FB0-8E39-9BDA23954248` | the corners and the sides of a text's frame |
| `60403D47-0C49-49B0-BDE8-1679608164A2` | [a constraint](#constraints) |
| `D3BD153B-EB8A-405E-9D29-69EE0C3D227C` | an offset |
| `24DB790E-3DCD-4336-AFA3-6F119EF2239B` | a tangent at the end of a spline |
| `8269E861-0BB7-47E0-9911-5AE3EC475058` | a circular pattern |
| `40800FB9-C2BE-494E-A047-7D76E82B9F6C` | a rectangular pattern |
| `8B369926-123F-4F9D-878E-6D4C076128D3` | what holds a text to its frame |
| `9D30FCDC-EA07-4141-93E2-918B1A59E962` | what holds a text to a path |
| `8C780195-72C0-4a56-A911-E43AB14357F2` | [a dimension](#dimensions): a distance |
| `664AD49F-207F-4CD5-8555-DD269E9F09EA` | a diameter |
| `8EDAC24D-35D4-4591-B8E7-B3EA081C9DF0` | a radius |
| `6EEAFDE5-59C4-424D-8EBE-77CDBC562017` | an angle |
| `D91D429C-1BB5-4640-B49F-69AF14F463E9`, `A085449A-5144-4B2B-B455-7F7035A40559` | [a parameter](#parameters), a number and a whole number |
| `7A6A3D31-BE74-4E19-9115-20642944C2E4` | its expression |

The first eight digits are enough to tell them apart. Compare without regard to case. The six classes from the offset to the text on a path all have the plain constraint's GUID as their base, so a class with that base that isn't in the table is some other constraint.

## The sketch

A step's record of class `8DA771B7` has a link to the sketch. It is 35 bytes in, or 11, 22 or 33 further on, after links to other things.

The sketch's own record:

| At | What |
| --- | --- |
| +20 | attributes |
| next | a string (UTF-16): `0_` and the sketch's id |
| next | 8 bytes |
| next | a 1, and the list of its constraints |
| next | a 1, and the list of its dimensions |

In the oldest files there are no attributes and no string. The byte at +29 is a 1, and the two lists follow it with nothing between them.

Its second record, found through the directory's second table:

| At | What |
| --- | --- |
| +19 | a link to its placement |
| +52 | the list of everything in it: points, curves, text and dimensions. +41 in the oldest files |

The placement is a record of its own. The byte at +21 is 1 when it is the identity, and nothing follows. Otherwise there are sixteen doubles from +22, [row by row](fusion-design.md#matrices), that take the sketch's coordinates to its component's.

## Points and curves

All of them have their attributes at +20. After those:

**A point:** a link, 8 bytes of flags, and three doubles: where it is.

**A line:**

| | What |
| --- | --- |
| 3 doubles | where it starts |
| 3 doubles | from there to its end |
| 3 doubles | the same with a length of 1 |
| 3 doubles | the normal of the sketch |
| link | the point at its **end** |
| link | the point at its **start** |
| flags | see below |

**An arc or a circle:**

| | What |
| --- | --- |
| 3 doubles | the centre C |
| 3 doubles | the normal N |
| 3 doubles | the direction X that angles are counted from |
| double | the radius r |
| 2 doubles | the angles it starts and ends at |
| link | the point at its centre |
| link | the point at its end, or nothing for a circle |
| link | the point at its start, or nothing for a circle |
| flags | see below |

```
P(t) = C + r · (X cos t + (N × X) sin t)
```

**An ellipse:** the centre, two directions of 3 doubles each, the two radii that go with them, the start and end angles, and a link to the point at its centre. That the first radius goes with the first direction is inferred, since very few were met.

**A spline**, in its second record. From +19 it has a link, and some others whose number varies. Then:

| | What |
| --- | --- |
| `u32` | the degree |
| double | a tolerance |
| `u32`, `u32`, `u32` | how many knots, the same again or more (room that was set aside), and 8 |
| doubles | the knots, each as often as it counts |
| `u32`, `u32`, `u32` | how many weights, or 0 when it has none, then room and 8 as above |
| doubles | the weights |
| `u32`, `u32`, `u32` | how many control points, then room and 8 |
| 3 doubles each | the control points |

Look for the degree from +20 on: a number from 1 to 9 with the count of knots 12 bytes after it, a number at least as large at 16, and an 8 at 20. There are as many knots as control points, plus the degree, plus 1. Of its links to points, the first is the end and the second the start, as with a line.

**Flags of a line**, counted from the byte after its last link:

| At | What |
| --- | --- |
| +3 | not known |
| +4 | 1 for a line that was probably projected from something else (inferred: few of them have constraints) |
| +7 | 0 for an ordinary line, 1 for a construction line, 2 probably for a centre line. Inferred: nearly every axis of symmetry has a 1 |

## Constraints

A record of class `60403D47`:

| At | What |
| --- | --- |
| +15 | `u32`, 0 |
| +19 | a byte of 1 |
| +20 | a numbered list of what it ties together, sorted by id |
| next | attributes |
| next | a link to the sketch |
| next | `u64`: what kind it is |
| next | a list of what it ties together, in the order that counts |
| next | a byte of 0 |

The kind is a single bit:

| Kind | Constraint | What is in the list |
| --- | --- | --- |
| `0x1` | coincident | two points, or a point and the curve it is on |
| `0x2` | collinear | two lines, or three points |
| `0x4` | concentric | two arcs or circles |
| `0x10` | parallel | two lines |
| `0x20` | perpendicular | two lines, or a line and an arc, whose centre is then on the line |
| `0x40` | horizontal | a line, or two points |
| `0x80` | vertical | a line, or two points |
| `0x100` | tangent | a line and an arc, or two arcs |
| `0x400` | symmetric | two points, arcs or lines, and then the axis, **always last** |
| `0x800` | equal | two lines or two arcs |
| `0x1000` | midpoint | a point and a line or an arc. With two curves and no point, their middles are in the same place |
| `0x2000` | polygon | the corners, and then the centre, **always last** |

Horizontal is along the sketch's x and vertical along its y.

`0x8` and `0x200` weren't met. One of them is probably Fusion's "smooth" (curvature) constraint. No constraint stands for something that is fixed, so that is probably one of the flags. Which one isn't known.

### The others

These are laid out in the same way, with a few more things between the attributes and the link to the sketch.

**An offset** (kind `0x2000000000`) has nothing more. Its list goes in pairs: a curve, and what became of it. In a few the pairs are in another order, or a curve has no partner, so check that two lines are parallel and that two arcs have the same centre before taking them for a pair. The distance is a [dimension](#dimensions) on one curve alone, the original.

**A tangent on a spline** (kind `0x100`) has three bytes more. With *a* and *b* for the two curves:

| Byte | |
| --- | --- |
| 1st | 1 if they meet at the start of *a*, 0 if at its end |
| 2nd | the same for *b* |
| 3rd | 1 if they run on in the same direction, end to start, and 0 if two starts or two ends meet |

**A circular pattern** (kind `0x10000000`):

| | What |
| --- | --- |
| link | the parameter for the angle |
| link | the parameter for the count |
| double | the angle |
| `u32` | how many, the original included |
| 9 bytes | zeros |

Its list has all curves of the original, then all of the first copy in the same order, and so on. The centre is last.

**A rectangular pattern** (kind `0x20000000`):

| | What |
| --- | --- |
| 3 bytes | the second is 1 when the distances are from the first to the last copy, and 0 when they are from one to the next |
| list | the lines that give its directions, 0 to 2 |
| `u32` | 0 |
| `u32` and as many `u32` | the copies that were left out, counted from 0 for the original |
| twice: | |
| `u32` | how many in this direction |
| link | the parameter for that |
| 3 doubles | the direction |
| double | the distance, which can be negative |
| link | the parameter for that |

Its list goes copy by copy as well, along the first direction first.

**A text in its frame** (kind `0x10000000000`) has a 0 and a link to the text. Its list has the frame's four sides. **A text on a path** (kind `0x20000000000`) has a 0, a link to the text, some flags, and for each letter a `u32` of 16 and a matrix of sixteen doubles. Its list has the path. Only one was met.

## Dimensions

All four begin like a constraint. Their numbered list has a link with the id 0 besides what is measured, unless the dimension is **driven**: one that only shows a length and holds nothing. After the attributes come the numbers, by kind:

| Kind | At | What |
| --- | --- | --- |
| distance | +0, +24 | 3 doubles each: the two ends of the dimension's line |
| | +48, +72 | 3 doubles each: where the lines to them start. That is at the points measured, or level with them |
| | +97 | double: the distance. It can be negative for an offset |
| diameter, radius | +0 | 3 doubles: the centre |
| | +24, +48 | 3 doubles each: the normal, and where angles are counted from |
| | +72 | double: the **radius**, for a diameter too |
| angle | +0 | double: the angle |

At the end of each record, whatever its kind:

| | What |
| --- | --- |
| link | its [parameter](#parameters), or nothing if it is driven |
| list | what it measures, in order |
| byte | 0 |

To find that end, go from the back: the list has one entry fewer than the numbered list at the start, or as many if the dimension is driven.

What a distance is of depends on what is in the list:

| In the list | The distance |
| --- | --- |
| two points | between them, or only its part along x or along y. The dimension's line says which: it runs from +0 to +24 |
| a line and a point | from the point to the line. A few are **twice** that, where the line is an axis and it stands for a diameter |
| two parallel lines | between them |
| two arcs with one centre | between their radii |
| one line or arc | how far its offset is |

A line's own length is a distance between its two points. An angle between two lines is either the one between their directions or the rest of a half turn, and what says which wasn't worked out.

Its text, as Fusion shows it, is a string further on, 224 bytes after the attributes for most distances. A second record of class `855F0A64-6286-4FFC-B918-BC394F600107` links to the sketch, at +19.

## Parameters

A parameter's record says which step it belongs to:

| At | What |
| --- | --- |
| +15 | `u32`, 0, and a byte of 1 |
| +20 | a numbered list with one link: **the step** |
| some way on | the value, and right after it a link to its expression |

The value is the double just before the link of class `7A6A3D31` (4 bytes earlier or later in different versions), or for a whole number the `u32` just before it.

The expression's record has a link back to the parameter at +39. At +50 are the strings that the [design page](fusion-design.md#parameters) lists: the expression, its role, its unit and its name, and then the value again.

This holds for every kind of step, joints included, and not only for sketches.

## How this was worked out

A rectangle has four lines and nothing else, so its record of four constraints with `0x40` and `0x80` by turns gave the first two kinds. The others were guessed from what they tie together. Each guess was then tested on the curves themselves: that two lines said to be parallel are, that a point said to be on a circle is, and so on, to within 0.0001 cm.

- **Constraints:** about 6,500 of the kinds in the table, from 26 designs. All of them hold.
- **Offsets:** 37 of 43 have the simple order of pairs.
- **Points and curves:** the ends of all lines and arcs but one line in 13,000 are where the points they link to are, and so are those of all but two of about 500 splines. Those two link to no points. Every arc is in the scene too, with the same radius and angle.
- **Dimensions:** in all of some 1,300 the value is what can be measured on the curves, apart from two on splines and some 40 on offsets, which weren't all compared. The parameter has the same value in all but two.
- **Lists:** every constraint and dimension is in the list of the sketch it links to, and none is in another.

The designs were saved by old and new versions of Fusion, with [format versions](fusion-design.md#a-step) from both ends of the range met so far.

## What isn't known

- the kinds `0x8` and `0x200`, and what a smooth constraint looks like
- the flag of something that is fixed, and most of the other flags of points and curves
- how a projected curve names what it was projected from
- what says which of two angles an angle's dimension is
- ellipses beyond their centre, directions and radii, and conic curves, which weren't met
- the fit points of a spline, and the handles on them
