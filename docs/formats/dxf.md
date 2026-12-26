# DXF drawings

Autodesk publishes the [DXF Reference](https://help.autodesk.com/view/OARX/2025/ENU/?guid=GUID-235B22E0-A567-4CF6-92D3-38A2306D73F3). unc reads a DXF as a flat drawing: each layer's outlines, for a laser cutter or a mill.

## The file

It is a list of pairs: a **group code**, a number that says what kind of value follows, and the value. As text each is on a line of its own.

**Binary** files begin with 22 bytes, `AutoCAD Binary DXF`, a line break, `1a` and a zero. After them the same pairs follow:

- a code is one byte up to R12, with 255 for "the next two bytes are the code", and two bytes from R13 on. The second byte after the start tells: from R13 on it is 0
- the code says how long the value is

| Codes | Value |
| --- | --- |
| 10–59, 110–149, 210–239, 460–469, 1010–1059 | double |
| 60–79, 170–179, 270–289, 370–389, 400–409, 1060–1070 | 2-byte whole number |
| 90–99, 420–429, 440–459, 1071 | 4-byte whole number |
| 160–169 | 8-byte whole number |
| 290–299 | one byte |
| 310–319, 1004 | bytes, after a one-byte length |
| the rest | text that ends in a zero |

Text is UTF-8 from AutoCAD 2007 on (`$ACADVER` of `AC1021` or more), and in a Windows code page before.

`$INSUNITS` in the header is the unit: 1 inches, 2 feet, 3 miles, 4 millimetres, 5 centimetres, 6 metres, 7 kilometres, 8 microinches, 9 thousandths of an inch, 10 yards, 11 ångströms, 12 nanometres, 13 microns, 14 decimetres. Millimetres are taken where it isn't there or is 0, which is common.

The pairs make sections: `0 SECTION`, `2` and a name, up to `0 ENDSEC`. `TABLES` has the layers (`0 LAYER`, with a name at 2, a colour at 62 and a true colour at 420), `BLOCKS` the blocks (`0 BLOCK` with a name at 2 and a base point at 10, 20, 30, then entities up to `0 ENDBLK`) and `ENTITIES` what is drawn. Every `0` starts another entity, and all pairs up to the next are its own.

## What is drawn

`LINE`, `CIRCLE`, `ARC`, `LWPOLYLINE`, `POLYLINE` with its `VERTEX` entities up to `SEQEND`, `ELLIPSE`, `SPLINE`, `HATCH` (its outlines), `SOLID`, `TRACE`, `3DFACE`, and `INSERT` with blocks in blocks, scaled, turned and in rows and columns.

The codes that matter, with angles in degrees:

| Entity | Codes |
| --- | --- |
| all | 8 layer, 62 colour, 67 paper space, 210, 220, 230 extrusion |
| `LINE` | 10, 20, 30 to 11, 21, 31 |
| `CIRCLE`, `ARC` | 10, 20, 30 centre, 40 radius, 50 and 51 start and end, anticlockwise |
| `LWPOLYLINE` | 70 (1 is closed), 38 height, then for each vertex 10, 20 and maybe 42 bulge |
| `POLYLINE` | 70 (1 closed, 8 in space, 16 and 64 meshes, which aren't drawn), then `VERTEX` entities with 10, 20, 30, 42. A `VERTEX` with 128 in its 70 isn't a point |
| `ELLIPSE` | 10, 20, 30 centre, 11, 21, 31 the major radius from there, 40 ratio, 41 and 42 start and end, in radians |
| `SPLINE` | 71 degree, 40 each knot, 10, 20, 30 each control point, 41 each weight, 11, 21, 31 each fit point |
| `INSERT` | 2 the block, 10, 20, 30 where, 41, 42, 43 scale, 50 turn, 70 and 71 columns and rows, 44 and 45 the space between them |
| `SOLID`, `TRACE`, `3DFACE` | 10, 20, 30 to 13, 23, 33, the corners. With three the last is repeated or missing |

A block's point p goes to: p less the base point, scaled, plus the column's and row's offset, turned, plus where the insert is.

A `HATCH` has its outlines in order, after 91, how many:

1. 92, flags. With 2 in them it is a polyline: 72 whether it has bulges, 73 whether it is closed, 93 how many vertices, then 10, 20 and maybe 42 for each
2. otherwise 93, how many edges, and for each 72, its kind: 1 a line (10, 20, 11, 21), 2 an arc (10, 20, 40 radius, 50, 51, 73 anticlockwise), 3 an ellipse's arc (10, 20, 11, 21 the major radius, 40 ratio, 50, 51, 73), 4 a spline (94 degree, 73, 74, 95 knots, 96 points, then 40s, then 10, 20 and maybe 42 each)
3. 97 and as many 330 as it says, which aren't needed

What is easy to get wrong:

- **Bulges.** A polyline's vertex can have one (code 42): the tangent of a quarter of the angle of the arc to the next vertex. Positive is anticlockwise. With A the angle, 4 · atan(bulge), and c the distance between the vertices, the centre is c / (2 tan(A / 2)) to the left of the middle between them.
- **An extrusion of (0, 0, −1)** mirrors an entity's own X. Some CAM programs write arcs so.
- **An ellipse's ends** are parameters and not angles. In a hatch's edge, though, they are true angles. A clockwise edge of a hatch has its angles mirrored: it runs from −51 to −50, and then the other way round.
- **A `SOLID`'s last two corners** are crosswise: its outline goes 1, 2, 4, 3.
- **Paper space** (code 67 is 1) holds a sheet's frame and title. It is only drawn when there is nothing else.
- **A block that holds itself**, straight or through another, is left out.
- **Arcs of a whole turn** come out as nearly nothing after taking the remainder of 360.

unc draws each layer in its own colour, and doesn't read colours on single entities. An entity on layer `0` inside a block is on the layer of its `INSERT`.

Colours are AutoCAD's numbers or a true colour, `0xRRGGBB` (code 420):

- 1 red, 2 yellow, 3 green, 4 cyan, 5 blue, 6 magenta, 7 black or white, whichever shows, 8 and 9 grey
- 10 to 249: the hue is ((n − 10) div 10) × 15°. The last digit gives the brightness, 1, 0.8, 0.6, 0.5, 0.3 for 0, 2, 4, 6, 8, and an odd one is the same at half the saturation
- 250 to 255, from dark grey to white

## Not read

Text, dimensions, leaders, pictures, line types and widths, and solids (`3DSOLID`, which holds ACIS data). `.dwg` is another format, and not a public one.

## Checked on

About a hundred of ezdxf's public test files.
