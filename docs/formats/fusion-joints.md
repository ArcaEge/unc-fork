# How Fusion stores joints

A joint is a step in the timeline of the [design segment](fusion-design.md). It says which two parts it holds together, where on each, how they can move and how far. Its layout isn't published. unc doesn't read this yet: it only shows a joint as a step, with [its parameters](fusion-design.md#parameters), and draws parts where they ended up.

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

A joint's step links to one record of class `7F5A0426`, to its parameters, and to a record of class `2E3AC990` for each side, in the order of the joint's sides. A step of class `AA8B3D40` has one more of those before them, which isn't a side. Go through a step's record for a 1 and a `u64` that is the id of a record of the class wanted. The links aren't at fixed places.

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

`W` of the two sides is then the same, apart from how far the joint has moved. With `D = W₁⁻¹ · W₂`:

- **rigid:** `D` is the identity
- **revolute:** `D` is a turn about z
- **slider:** `D` is a move along z. In the one joint where it wasn't 0, it was the opposite of the rest position, so a slide seems to be counted as the first side's place seen from the second

### Which part is meant

The path is in numbers, and nothing gives an occurrence's number in its own record. Numbers are for the whole design, and one always means the same occurrence.

When the byte in the side is 2, the list before it has the same path as links, one for each number. When it is 3, find the occurrences like this:

1. **The outermost** is named by a GUID. Take the side's record of class `2E3AC990`, its link to a record of class `FF415D89`, and that one's link to a record of class `96CBEA21`. The first GUID in lower case there, in UTF-16, is that of the outermost occurrence. If it is all zeros the path is empty.
2. **Each one after it** is in the component of the one before. Take the occurrence that is both in that component and in the joint's list at +20.
3. **When there is more than one**, which happens in rigid groups, use a number that is known from another side or another joint.

Occurrences get their numbers about in the order they are made, so sorting both by number and by id nearly pairs them up. Don't rely on it: a few in one design were swapped.

### Occurrences and what holds them

The offsets of an occurrence's record vary, so go by its links:

- its component is the record of class `E03784ED` that it links to
- of the two GUIDs in it, in lower case and UTF-16, the **second** is the occurrence's own, which step 1 above looks for
- its placement is sixteen doubles, when it has one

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

The two doubles are the values of the step's parameters `Value1` and `Value2`, in that order. So when the first joint turns by a, the second turns by a · Value2 / Value1. The byte that is 0 or 1 may say that one of them is reversed, which is a guess.

## How this was worked out

Every joint of version 6 in the designs tried, 119 of them, reads to its last byte by the layout above. A layout that is wrong anywhere loses its place and doesn't.

- **The limits** were compared with the parameters of the same step. All that have a flag agree with a parameter, and all without a flag have none.
- **The parts** can be found in two ways in rigid groups, where the links stand beside the numbers. The number of each occurrence was taken from those, and compared with the way through GUIDs. The two agreed in every place where both gave an answer, over 500 in all.
- **The frames** were compared in the 104 joints that have two sides. In 88 the two frames share an origin and an axis, though in 4 of those one is turned about it by the joint's `alignAngle`. For the 15 joints where unc draws both parts, its own placements were used: 14 meet exactly and the other is a slider that has moved along z. The other 89 are between parts that unc doesn't draw, and only the placements in their occurrences' records were there to use. Those can be out of date, which would explain the 4 that are turned and the 15 that are apart by some distance. The z axes are parallel in all 104.

Dead ends:

- **Looking for the axis as a direction.** There is none. It is z of the frame.
- **Taking the frames in the design's coordinates.** They are in each part's own, so they look unrelated until the parts are placed.
- **Pairing numbers and occurrences by order.** It works for all but a few.

## What isn't known

- cylindrical, pin-slot and ball joints, which weren't met: their numbers, and the first two ways to move
- which way round a joint's sides were picked, and what its two faces or edges were
- the byte after the kind, and the link after each side's path
- versions 4 and 5 of the joint's class
- how a motion link says that it is reversed
- the two matrices and the two links to joint origins in a joint's step
- whether a joint is locked, or a part is fixed in place
- the constraints between parts that newer designs have in place of joints (steps of class `D0F69AAA-7BA0-4C9C-8A6D-7D01ADB39593`). Their second record, `B28DF3D0-D15C-42DE-A8BF-5D41200CDC00`, links to the occurrences they are between
