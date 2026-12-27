# How Fusion stores joints and constraints

A joint is a step in the timeline of the [design segment](fusion-design.md). It says which two parts it holds together, where on each, how they can move and how far. Its layout isn't published. unc reads this (`src/formats/fusion/joints.js`), and lets parts [move by it](#what-unc-makes-of-it). It draws them where they ended up.

Newer designs can also have [constraints](#constraints) between parts, which say one thing each, such as that two faces touch. They are on this page too.

Start with [the directory](fusion-design.md#the-directory) in `MetaStream.dat`, which gives every record's place and its class as a GUID. Links, lists, numbered lists and attributes are [as in sketches](fusion-sketches.md#common-parts). Offsets are from a record's tag, lengths are in centimetres and angles in radians.

What is stated plainly held in every joint tried, and guesses are called that. What was checked, and how, is [at the end](#how-this-was-worked-out).

## The classes

| Class GUID | What |
| --- | --- |
| `8DFDD543-F823-43AA-BDAF-C638E023F0A0` | a joint, as a step |
| `AA8B3D40-B67D-4AF1-B3CF-E1E00279B5F0` | an as-built joint or a rigid group, as a step |
| `02E8AA49-08B8-439C-A8C7-221BE20143D8` | a joint origin, as a step |
| `29098FE8-08FC-4FD8-9D31-42CF164F73EB` | a motion link, as a step |
| `7F5A0426-1D2A-4DC4-9F06-58631F69D2F5` | [the joint itself](#the-joint) |
| `2E3AC990-483D-4A55-8662-C064B976A957` | [what a step was given](#which-part-is-meant), one for each side of a joint |
| `FF415D89-A1DB-44AC-B824-E9A772B86ED4` | a link from that to the next |
| `96CBEA21-17E0-4BCB-BA77-04EA87B47934` | what was picked, with the GUID of its occurrence |
| `CE2913AA-CFE0-4F04-9102-24424ED3BCFA` | [an occurrence](#occurrences-and-what-holds-them) |
| `E03784ED-5E19-4E14-B9F2-3B07017018CD` | a component |
| `904F885E-D859-4755-A7EF-6EBED8732FAD` | the occurrences in a component |
| `3A218162-55F3-492E-93A4-390F8A56FBEA` | [a motion link itself](#motion-links) |
| `D0F69AAA-7BA0-4C9C-8A6D-7D01ADB39593` | a constraint, as a step |
| `B28DF3D0-D15C-42DE-A8BF-5D41200CDC00` | [the constraint itself](#constraints) |
| `239CEEDA-7044-4EFB-9014-D8C643BC0E9B` | a link from that to one of its rules |
| `123F7725-50F0-4CD9-B4BC-1FF66D221799` | a rule: at a distance from |
| `5326F5F0-9C10-4DEC-A017-52D0D8D04D63` | a rule: at an angle to |
| `9DEB695F-803B-4C31-95AA-CA24B16A807E` | a rule: in the middle of |

A joint's step links to one record of class `7F5A0426`, to its parameters, and to a record of class `2E3AC990` for each side, in the order of the joint's sides. A step of class `AA8B3D40` has one more of those before them, which isn't a side. Go through a step's record for a 1 and a `u64` that is the id of a record of the class wanted. The links aren't at fixed places. A step that uses joint origins has a list of links to them after its name, which the search for [the timeline's steps](fusion-design.md#a-step) doesn't expect. So that search misses it, and it has to be found by its class.

## The joint

This is the layout of version 6 of the class, by the directory's version number. Versions 4 and 5 are laid out differently and haven't been worked out. The parts vary in length, so read them in order:

| | What |
| --- | --- |
| +15 | a `u32` of 0 |
| +19 | a byte of 1 |
| +20 | a numbered list: every occurrence that is on the way to either side |
| next | attributes |
| next | six [ways to move](#ways-to-move), one after the other |
| next | `u32`: the kind of joint |
| next | a byte, 0 or 1. Not understood |
| next | `u32`: the joint's own number |
| next | a byte of 0 |
| next | `u32`: how many [sides](#sides) it has |
| next | the sides |
| last | 5 bytes of 0, and a link to a record of class `596C8B98`, which every joint in a design shares |

The kinds:

| Value | Kind | |
| --- | --- | --- |
| 0 | rigid | met |
| 1 | revolute | met |
| 2 | slider | met |
| 7 | planar | met, and named by how it can move |
| 11 | rigid group | met |

Others weren't met. Go by the ways to move for those, not by the number.

A rigid group has a side for each part in it, from 2 to over 80. All others have 2.

### Ways to move

A joint can turn about and slide along the x, y and z axes of its own frame. The six are in this order:

| Place | Axis code | Way |
| --- | --- | --- |
| 1st | | turn about x (guessed) |
| 2nd | | turn about y (guessed) |
| 3rd | 2 | turn about z |
| 4th | 6 | slide along x |
| 5th | 7 | slide along y |
| 6th | 8 | slide along z |

The first two were always empty in what was tried. Their codes would be 0 and 1.

Each is a list. When its count is 0 the joint can't move that way, and nothing follows. When it is 1, the link is to the joint itself, and 40 bytes follow it:

| At | Type | What |
| --- | --- | --- |
| +0 | byte | 1 if it has a maximum |
| +1 | byte | 1 if it has a minimum |
| +2 | byte | 1 if it has a rest position |
| +3 | double | always 0 in what was tried |
| +11 | byte | the same |
| +12 | double | the maximum |
| +20 | double | the minimum |
| +28 | double | the rest position |
| +36 | `u32` | the axis code |

A limit counts only if its flag is set. They are the same numbers as the values of the step's parameters `RotateMaximum`, `RotateMinimum`, `SlideMaximum`, `SlideMinimum` and `SlideRest`. With no flag set there is no such parameter.

So a revolute joint has the third way alone, a slider the sixth, a planar joint the third, fourth and fifth, and a rigid one none. **The axis of a revolute joint or a slider is always z of its frame**, however it was picked in Fusion.

### Sides

| | What |
| --- | --- |
| byte | 1 when the frame is the identity, and then nothing for it follows |
| 16 doubles | if that byte was 0: the frame, [row by row](fusion-design.md#matrices) |
| list | the occurrences on the path, outermost first, when the next byte is 2. Otherwise empty |
| byte | 2 or 3: whether the path is in that list |
| `u32` | the length n of the path |
| n `u32` | the path as occurrence numbers, outermost first |
| link | not understood. A record in this segment with that id, if there is one, has nothing to do with joints, so the id seems to be from somewhere else. It can be a [longer link](#parts-in-linked-designs) |
| list | one link, to the component the path starts in |

The **frame** is the joint's own set of axes, in the coordinates of the part at the end of the path. The offsets and the angle that a joint was given (`alignOffsetX`, `alignOffsetY`, `alignOffsetZ`, `alignAngle`) are already in the frames. This was seen in the two joints with such values whose parts unc draws.

A path of length 0 is the component that it starts in. That is how a part is joined to the design itself.

To place the joint in the design, multiply the placements of the occurrences along the path, outermost first, and then the frame:

```
W = P₁ · P₂ · … · Pₙ · F
```

If the component the path starts in isn't the root, put the placement of that component first. Take [where the parts are now](fusion-design.md#where-things-have-been-moved-to), and not where they were put in.

`W` of the two sides is then the same, apart from how far the joint has moved. With `D = W₂⁻¹ · W₁`, which is the first side seen from the second:

- **rigid:** `D` is the identity
- **revolute:** `D` is a turn about z, right-handed, by the joint's value
- **slider:** `D` is a move along z by the joint's value
- **planar:** `D` is a move in x and y and a turn about z

That it is the first seen from the second, and not the other way round, rests on two things. The one slider that wasn't at 0 was at its rest position, counted that way. And the turns of [linked joints](#motion-links) come out right only if both are counted alike.

### Which part is meant

The path is in numbers, and nothing gives an occurrence's number in its own record. Numbers are for the whole design, and one always means the same occurrence. The numbers after an occurrence of a [linked design](#parts-in-linked-designs) are the linked design's own, so they start again from 1.

When the byte in the side is 2, the list before it has the same path as links, one for each number. When it is 3, find the occurrences like this:

1. **The outermost** is named by a GUID. Take the side's record of class `2E3AC990`, its link to a record of class `FF415D89`, and that one's link to a record of class `96CBEA21`. The first GUID in lower case there, in UTF-16, is that of the outermost occurrence. If it is all zeros the path is empty.
2. **Each one after it** is in the component of the one before. Take the occurrence that is both in that component and in the joint's list at +20.
3. **When there is more than one**, which happens in rigid groups, use a number that is known from another side or another joint.
4. **When that doesn't settle it**, and as many occurrences are left in that component as numbers, pair them in order.

Occurrences get their numbers about in the order they are made, which is why the last step works. Leave it to the end, since a few in one design were swapped. In a rigid group that does no harm, as all of them are held together anyway.

### Occurrences and what holds them

The offsets of an occurrence's record vary, so go by its links:

- its component is the record of class `E03784ED` that it links to
- of the two GUIDs in it, in lower case and UTF-16, the **second** is the occurrence's own, which step 1 above looks for
- its placement is sixteen doubles, when it has one
- from +20 it has a numbered list, attributes, and then a byte that is 1 when it is **held still in the component it is in**. Fusion calls this "ground to parent"

What that last byte means is worked out from where it is set. It is common on parts made in place and rare on linked designs, as Fusion does it, and the paths of all 104 joints that were tried have at least one occurrence without it. A design can have it nowhere. The attributes here can be of a third type, `IntrinsicMetaTypebool`, whose value is one byte.

The occurrences in a component are the links of the record of class `904F885E` whose id is the next one of that class after the component's.

### Parts in linked designs

A link to something inside a [linked design](fusion.md#linked-designs) is longer than others, 60 bytes:

| At | Type | What |
| --- | --- | --- |
| +0 | byte | 1 |
| +1 | `u64` | the id, in the other design |
| +9 | byte | 1, where other links have a 0 |
| +10 | `u64` | a number for the other design |
| +18 | byte | 0 |
| +19 | `u32` | 36 |
| +23 | 36 bytes | the GUID of the record's class, in ASCII |
| +59 | byte | 0 |

It can stand anywhere that a link can, in lists too.

## Motion links

A motion link's step links to a record of class `3A218162`, version 2:

| At | What |
| --- | --- |
| +20 | a numbered list of the two joints, in no fixed order |
| next | attributes |
| next | `u32`: the motion link's own number |
| next | two links: the first joint and the second |
| next | 22 bytes: `u32`s of 2, 2, 0 and 0, a byte that is 0 or 1, and 5 bytes of 0 |
| next | two doubles: how far the first joint moves, and how far the second does with it |

The two doubles are the values of the step's parameters `Value1` and `Value2`, in that order. So when the first joint turns by a, the second turns by a · Value2 / Value1. If the byte that is 0 or 1 is a 1, the second goes the other way. That was checked on gears that mesh, which have to turn opposite ways: with each joint counted as its first side seen from its second, all of them did.

## Constraints

A constraint ties two parts by one or more **rules**. Fusion calls it a relationship inside: the name in the step's record is `GeometricRelationship` in UTF-16, with its number after it as a `u32`.

The step links to one record of class `B28DF3D0`, and to one of class `2E3AC990` for each side, as a joint's step does. The constraint itself is version 1:

| | What |
| --- | --- |
| +15 | a `u32` of 0 and a byte of 1 |
| +20 | a numbered list: every occurrence on the way to any side |
| next | attributes |
| next | a list of its rules, by way of records of class `239CEEDA` |
| next | a link to its step |
| next | `i32`: −1, or a small number. Not understood |
| next | a byte of 0 |
| next | `u32`: how many sides. 2, or now and then 3 |
| next | the sides, [as a joint has them](#sides) |
| last | 5 bytes of 0 and a link |

The sides' frames were all the identity. What the parts are held by is in the rules. A record of class `239CEEDA` has a link to its rule at +21, and then one back to the constraint.

### Rules

| | Distance, `123F7725` | Angle, `5326F5F0` | Middle, `9DEB695F` |
| --- | --- | --- | --- |
| version | 0 | 2 | 0 |
| a `u32` at +21: what it is | 3, 4 or 5 | 1 | 2 or 3 |
| its value, a double | +45 | +82, in radians | none |
| what follows starts at | +53 | +90 | +25 |

And then, the same for all:

| | What |
| --- | --- |
| `u32` | n, how many things it ties: 2, or 4 for a middle |
| n × 3 doubles | a point on each, probably where it was picked. Not needed |
| `u32` | how they face: 1 if their z axes point the same way, 2 if opposite ways, 0 if neither |
| `u32` | n again |
| n `u32` | what each thing is: 1 a line, such as the axis of a round face, 2 a plane, 3 also a line, probably that of a round edge |
| `u32` | n again |
| n frames | each a byte that is 1 for the identity, or a 0 and [sixteen doubles](fusion-design.md#matrices) |
| `u32` | 0 |
| `u32` | 2, the sides |
| the sides | as in a joint, but without the byte and the matrix for a frame |
| link | back to the record of class `239CEEDA` |
| byte, `u32` | not understood, and 2 |
| 2 strings | what was picked, `u32` length and ASCII: `Face`, `Edge`, `Plane` or `2Faces` |

A **frame** has the thing's point as its origin, and as its z the direction of a line or the normal of a plane. It is in the coordinates of the part at the end of its side's path. The first half of the frames is of the first side, and the second half of the second.

With the frames placed in the design as a joint's are, p₁ and p₂ their origins, z₁ and z₂ their z axes, and v the value:

| Rule | What | Holds when |
| --- | --- | --- |
| distance | 3: two lines | z₁ and z₂ are parallel, and p₂ is on the first line. v is 0 |
| distance | 4: a line and a plane | z₁ is square to z₂, and (p₁ − p₂) · z₂ = v |
| distance | 5: two planes | z₁ and z₂ are parallel, and (p₂ − p₁) · z₁ = v |
| angle | 1: two planes | z₁ · z₂ = cos v, or −cos v when they face opposite ways |
| middle | 3: two planes and two planes | the plane halfway between the first two is the one halfway between the others |
| middle | 2: two planes and one | the same, with the third plane itself. The fourth frame is square to it and isn't needed |

The two planes of a middle need not be parallel. Halfway is then the plane that halves the angle between them.

### What a constraint lets a part do

No rule says how a part may move. That has to be worked out from all that ties it. Each rule stops some of the six small motions of one part against the other, a turn and a move about each axis:

- **two lines:** no move across the line, and no turn but about it
- **two planes, or a middle:** no move along the normal, and no turn but about it
- **a line and a plane:** no move along the normal, and no turn about the direction square to both the line and the normal
- **an angle:** no turn about z₁ × z₂. For parallel planes, no turn but about the normal

As rows of six numbers, a turn about the origin and a move, "no move along n at the point p" is (p × n, n), and "no turn about n" is (n, 0). The motions that all rows leave are what the part can do. unc does this in `src/assembly/freedom.js`, and then names the joint that lets the same happen: none left is fastened, one turn is revolute, one move a slider, and so on.

The rows only say what can start to move. A line at a distance from a plane, together with two planes that touch, is a pin in a slot, and the pin has to be put where the line is.

## What unc makes of it

unc gives the joints as `design.joints`, with components for occurrences and frames in the design's coordinates:

- a joint's `a` is its **second** side and `b` its first, so that a turn or a slide of `b` against `a` is counted as Fusion does. The root component is the ground, `null`
- the kind is from the ways to move: none is fastened, 3rd is revolute, 6th a slider, 3rd and 6th cylindrical, 3rd and 4th a pin slot, 3rd to 5th planar, 1st to 3rd a ball. The ones that weren't met are guesses
- limits are counted from where the parts are drawn, by taking off the joint's value there
- a rigid group is a fastened joint from its first part to each of the others
- motion links are `design.relations`
- constraints are joints as well, of the kind that what they leave free amounts to. Two groups of parts that can't move within themselves are looked at together, with all constraints and joints between them, since several constraints on different parts can fix one group to the other. Where no usual joint does the same, each rule is one by itself: `along` for a line and a plane, and `parallel` for parallel planes at any distance
- a rule that doesn't hold where the parts are drawn is left out

Joints don't say everything about what moves together:

- a part that is held still in its component goes along with it (`design.carried`), or if that is the root it doesn't move at all (`design.grounded`)
- a part that isn't held can be dragged out of its component in Fusion. In unc it goes along with it, unless joints or constraints already tie the two together some way. If it has nothing but a constraint to its own component that would let it slip out, it goes along as well
- when nothing in a design is held still, its first part is

The joints of a linked design come along each time it is placed. Without the directory no joints are read, and parts can't be moved by them.

## How this was worked out

Every joint of version 6 in the designs tried, 119 of them, reads to its last byte by the layout above. A layout that is wrong anywhere loses its place and doesn't.

- **The limits** were compared with the parameters of the same step. All that have a flag agree with a parameter, and all without a flag have none.
- **The parts** can be found in two ways in rigid groups, where the links stand beside the numbers. The number of each occurrence was taken from those, and compared with the way through GUIDs. The two agreed in every place where both gave an answer, over 500 in all.
- **The frames** were compared in the 104 joints that have two sides, with the placements that unc draws the parts at. In every one the two frames share an origin and all their axes, but for one slider that has moved along z.
- **The constraints**, 101 with 163 rules in all, read by the layout above to their last string. 160 of the rules are between parts that could be placed, and each was worked out from the placements. All held to within 0.02 millimetres, but for one middle between faces that aren't parallel, which was off by half a millimetre.
- **Moving the parts** was tried for each one that joints or constraints leave free, in two directions. All joints and rules held, and joints stopped at their limits.

Dead ends:

- **Looking for the axis as a direction.** There is none. It is z of the frame.
- **Taking the frames in the design's coordinates.** They are in each part's own, so they look unrelated until the parts are placed.
- **Pairing numbers and occurrences by order alone.** It works for all but a few.
- **Leaving out linked designs.** The parts of an assembly are often designs of their own, and joints between them can't be checked without those. A few joints looked out of place until they were read.
- **Taking joints from the timeline.** Some steps have no place there that can be read.

## What isn't known

- cylindrical, pin-slot and ball joints, which weren't met: their numbers, and the first two ways to move
- which way round a joint's sides were picked, and what its two faces or edges were
- the byte after the kind, and the link after each side's path
- versions 4 and 5 of the joint's class
- how a motion link says that it is reversed
- the two matrices and the two links to joint origins in a joint's step
- whether a joint is locked
- the paths in a rigid group that go through a linked design into another one inside it
- constraints of other kinds than those above, such as tangent ones, which weren't met. The way a rule with a plane first and a line second is written wasn't either
- how a constraint that is switched off is marked
- the third side that a few constraints have. Each rule has two
