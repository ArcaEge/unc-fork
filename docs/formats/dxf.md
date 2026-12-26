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

`$INSUNITS` in the header is the unit. Millimetres are taken where it isn't there or is 0, which is common.

## What is drawn

`LINE`, `CIRCLE`, `ARC`, `LWPOLYLINE`, `POLYLINE` with its `VERTEX` entities up to `SEQEND`, `ELLIPSE`, `SPLINE`, `HATCH` (its outlines), `SOLID`, `TRACE`, `3DFACE`, and `INSERT` with blocks in blocks, scaled, turned and in rows and columns.

What is easy to get wrong:

- **Bulges.** A polyline's vertex can have one (code 42): the tangent of a quarter of the angle of the arc to the next vertex. Positive is anticlockwise.
- **An extrusion of (0, 0, −1)** mirrors an entity's own X. Some CAM programs write arcs so.
- **An ellipse's ends** are parameters and not angles. In a hatch's edge, though, they are true angles. A clockwise edge of a hatch has its angles mirrored.
- **A `SOLID`'s last two corners** are crosswise: its outline goes 1, 2, 4, 3.
- **Paper space** (code 67 is 1) holds a sheet's frame and title. It is only drawn when there is nothing else.
- **A block that holds itself**, straight or through another, is left out.
- **Arcs of a whole turn** come out as nearly nothing after taking the remainder of 360.

Colours are AutoCAD's numbers (1 to 9 by name, 10 to 249 in 24 hues, 250 to 255 grey) or a true colour (code 420). 7 is black or white, whichever shows. An entity without one has its layer's.

## Not read

Text, dimensions, leaders, pictures, line types and widths, and solids (`3DSOLID`, which holds ACIS data). `.dwg` is another format, and not a public one.

## Checked on

About a hundred of ezdxf's public test files.
