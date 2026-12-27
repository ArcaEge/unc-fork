# FreeCAD files: `.FCStd`

FreeCAD is open source, so its own code is the specification: `App/Document.cpp` and `App/Property*.cpp` for the document, and each workbench for its objects. This page is a map of what is where, what unc does with it, and what to watch for.

## The archive

A `.FCStd` is a zip.

| Entry | What it is |
| --- | --- |
| `Document.xml` | every object, its type, its properties |
| `GuiDocument.xml` | how each was shown: visible or not, colours. Missing from files saved without the interface |
| `*.brp` | a shape each, in OpenCascade's BREP text |
| `*.bin` | the same in binary, when that is chosen in the settings. Not read |
| `*.bms` | a mesh object's triangles |
| `ShapeAppearance…`, `DiffuseColor…` | colours, one for each face |
| `thumbnails/Thumbnail.png` | a picture, when that setting is on |

The names are given by the properties that use them, and are only a convention.

Lengths are in millimetres and angles in degrees. Nothing in the file is a display mesh for a solid, so solids have to be triangulated, which takes OpenCascade. (Some `.brp` files carry triangles too. They aren't used.)

## `Document.xml`

It is written by a machine: every value is in an attribute, and there is no text between tags. In outline:

```xml
<Document>
  <Objects Count="1"><Object type="PartDesign::Body" name="Body" id="1"/></Objects>
  <ObjectData Count="1">
    <Object name="Body">
      <Properties Count="2">
        <Property name="Label" type="App::PropertyString"><String value="Bracket"/></Property>
        <Property name="Shape" type="Part::PropertyPartShape"><Part file="PartShape.brp"/></Property>
      </Properties>
    </Object>
  </ObjectData>
</Document>
```

`Objects` has each object's type, and `ObjectData` its properties, tied by `name`. The name never changes, and `Label` is what a person sees. `GuiDocument.xml` is the same with `ViewProviderData` and `ViewProvider`, and there `Visibility`, `ShapeAppearance`, `DiffuseColor`, `ShapeColor` and `OverrideMaterial` count.

| Property type | Its value |
| --- | --- |
| `App::PropertyLength` and other numbers | `Float` or `Integer`, `value` |
| `App::PropertyPlacement` | `Px`, `Py`, `Pz` and a quaternion `Q0`, `Q1`, `Q2`, `Q3`, with **`Q3` the real part** |
| `App::PropertyLink` | `Link`, `value` is the object's name |
| `App::PropertyLinkList` | `LinkList` with a `Link` for each |
| `App::PropertyLinkSub` | `LinkSub`, `value` is the object, with a `Sub` for each of its faces or edges (`Face3`) |
| `App::PropertyXLink` | `XLink`, `name` is the object, `file` the other file if it is in one, `sub` a path |
| `App::PropertyEnumeration` | `Integer`, `value`, counted from 0. The names are only there for an enumeration an add-on made, so the others need a list in the reader |
| `Part::PropertyPartShape` | `file`, the entry with the shape |
| `App::PropertyExpressionEngine` | which properties are worked out, and from what |

A placement with the quaternion (x, y, z, w) = (`Q0`, `Q1`, `Q2`, `Q3`) is

```
1 − 2(y² + z²)   2(xy − zw)      2(xz + yw)      Px
2(xy + zw)       1 − 2(x² + z²)  2(yz − xw)      Py
2(xz − yw)       2(yz + xw)      1 − 2(x² + y²)  Pz
```

An object that holds others lists them in `Group`. The place of something is the placement of each `App::Part` or assembly round it, from the outside in, and then its own. The shape in a `.brp` already has the object's own placement in it.

## What is drawn

- A `PartDesign::Body` is one body. Its shape is that of its `Tip`, and features after the tip are kept in the file but not shown. The features inside it are its history, not more bodies.
- Any other object with a 3D shape outside a body is a body too.
- `App::Part` and assemblies place what is in them, one inside another.
- `App::Link` shows another object in another place. Its placement takes the **place of** the target's, unless `LinkTransform` is set, and then it is added to it. With L the link's placement (`LinkPlacement`, or `Placement` where that is missing) and T the target's, the target's shape is moved by L · T⁻¹, or by L with `LinkTransform`. A link can lead into another file, which has to be beside this one.
- A `BuildingPart` (a level or a building) has the shapes of everything in it as a shape of its own. FreeCAD doesn't draw that, and drawing it shows everything twice.
- Draft's 2D objects are outlines, and go with the sketches.

## History

Each `PartDesign` feature has saved the whole body as it was after it. So rolling back only takes showing another feature's shape. For the other workbenches, a feature's own shape is shown until a later one uses it, as FreeCAD does by hiding it.

Sketch constraints are numbers. Those that are dimensions: 6 distance, 7 horizontal distance, 8 vertical distance, 9 angle, 11 radius, 18 diameter.

## Colours and materials

- **FreeCAD 1.0 and after**, `ShapeAppearance`: a `u32` count, then for each material 24 bytes (ambient, **diffuse 4 bytes in**, specular and emissive colours, shininess, transparency), then three strings after a `u32` length each. The third, a UUID, came with a later version of the property.
- **Before**, `DiffuseColor`: a `u32` count, then a colour for each face.

A colour is a `u32`, `0xRRGGBBAA`. The last byte isn't used.

`ShapeMaterial` (1.0 and after) names a material by its UUID in FreeCAD's library. unc has the list of the standard ones with their densities. Older files have the material's card in a `Material` map.

## Assemblies

FreeCAD's own Assembly workbench (1.0 and after) keeps joints as Python objects:

| Property | |
| --- | --- |
| `JointType` | Fixed, Revolute, Cylindrical, Slider, Ball, Distance and others |
| `Reference1`, `Reference2` | an object, and the path to a face, edge or vertex |
| `Placement1`, `Placement2` | the joint's coordinate system on each side, **in the coordinates of the object that the path leads to** |
| `EnableAngleMin`, `AngleMin` and so on | the limits, in degrees and millimetres |

FreeCAD 1.0 has the reference start at the assembly, with the whole path. Later versions start at the part that moves. Both are read. A fixed part has a `GroundedJoint` with an `ObjectToGround`.

In 1.0 `JointType` is its place in this list: Fixed, Revolute, Cylindrical, Slider, Ball, Distance, Parallel, Perpendicular, Angle, RackPinion, Screw, Gears, Belt. Joints are `App::FeaturePython` objects whose `Proxy` has the class `Joint`.

A reference's path is names with dots between them, and a face, edge or vertex at the end: `Part.Body.Face3`. To find the joint's coordinate system, go down it and multiply the placements, up to the first link, body or plain shape, and then by `Placement1`. Its z is the joint's axis.

Limits count from where the two coordinate systems coincide. unc counts from where the parts are drawn, and takes the difference off.

## BREP text

OpenCascade documents this in ["BREP Format"](https://dev.opencascade.org/doc/overview/html/specification__brep_format.html). What follows is enough to read exact shapes and edges.

After a line or two that name the program and the version, it is tables, each after a line with its name and a count: `Locations`, `Curve2ds`, `Curves`, `Polygon3D`, `PolygonOnTriangulations`, `Surfaces`, `Triangulations`, `TShapes`. In all but the last, only the order of the numbers counts, and line breaks are spaces. Tables are counted from 1. Tables that aren't wanted can be skipped, by looking for the line that starts the next.

### Locations

| Starts with | Then |
| --- | --- |
| 1 | twelve numbers, a 3 × 4 matrix row by row, with the offset last in each |
| 2 | pairs of a location's number and a power, up to a 0. Multiply them: for `a p b q 0`, it is Bᑫ · Aᵖ. A negative power is the inverse |

Location 0 is no move.

### Curves

A point is three numbers. *Axes* are twelve: the centre P, the normal N, X and Y.

| Starts with | Then |
| --- | --- |
| 1 line | point, direction: P + t D |
| 2 circle | axes, radius: P + r (X cos t + Y sin t) |
| 3 ellipse | axes, major and minor radius |
| 4 parabola | axes, focal length f: P + t²/(4f) X + t Y |
| 5 hyperbola | axes, major and minor radius: P + a X cosh t + b Y sinh t |
| 6 Bézier | rational (0 or 1), degree, then degree + 1 poles, each a point and, if rational, a weight |
| 7 B-spline | rational, periodic, degree, how many poles, how many knots, the poles as above, then each knot and how often it is repeated |
| 8 trimmed | two parameters, then the curve |
| 9 offset | distance, direction, then the curve. Moved sideways by the tangent × that direction |

Weights are separate: the poles aren't multiplied by them.

**A periodic B-spline** has to be unrolled as OpenCascade does it, or its ends don't meet. Repeat the knots as often as they say. With m the repeats of the first, take e = degree + 1 − m. Put the last e knots before the final one's repeats in front, less the period, and the first e after the first one's repeats at the end, plus the period. Go round the poles again until there are knots − degree − 1.

### Surfaces

| Starts with | Then |
| --- | --- |
| 1 plane | axes |
| 2 cylinder | axes, radius |
| 3 cone | axes, radius, half angle in radians |
| 4 sphere | axes, radius |
| 5 torus | axes, major and minor radius |
| 6 extrusion | direction, then a curve |
| 7 revolution | point, direction, then a curve |
| 8 Bézier | rational in u, in v, degree in u, in v, then the poles, v fastest, with weights if either is rational |
| 9 B-spline | rational in u, in v, periodic in u, in v, degree in u, in v, poles in u, in v, knots in u, in v, then the poles, v fastest, then the knots in u with their repeats, and in v |
| 10 trimmed | four parameters, then the surface |
| 11 offset | distance, then the surface |

A coordinate system can be left-handed (X × Y is −N). The surface then faces the other way.

### Shapes

For each shape:

1. a line with its type: `Ve` vertex, `Ed` edge, `Wi` wire, `Fa` face, `Sh` shell, `So` solid, `CS` compsolid, `Co` compound
2. lines of its own, see below
3. a line of seven digits, 0 or 1: flags
4. the shapes in it, each as a sign and a number, a space, and a location: `+12 0`. It ends with a `*`, and can run over lines

| Type | Its own lines |
| --- | --- |
| `Ve` | a tolerance, then a line with its point |
| `Ed` | a line of a tolerance and three flags, the last 1 when the edge is only a point. Then lines for its curves. One that starts with 1 is its curve in space: `1`, the curve, a location, and the parameters it runs from and to |
| `Fa` | a flag, a tolerance, the surface, a location |

**Shapes are numbered from the end.** Of n shapes the first that is written is number n, and the last is 1. After the table a line like `+1 0` says which shape is the whole.

A sign is `+` forward, `-` reversed, `i` inside or `e` outside. Only the first two are drawn. Signs multiply on the way down, and locations too: a point of a shape is moved by its curve's or surface's location, then those of the shapes round it, from the inside out.

- The vertex with a `+` in an edge is at the start of its range, and the one with a `-` at the end.
- A wire can list its edges in any order, so join them by their vertices.
- A face's normal is its surface's (X × Y for a plane), the other way if the face is reversed.

unc reads the edges and the exact shape from this text by itself, and leaves the meshing to OpenCascade.

## Mesh files (`.bms`)

| At | What |
| --- | --- |
| +0 | `u32` `0xA0B0C0D0`, which also shows which end comes first |
| +4 | `u32` version, `0x010000` |
| +8 | 256 bytes of filler |
| +264 | `u32` how many points |
| +268 | `u32` how many triangles |
| +272 | the points, three floats each |
| after them | the triangles, 24 bytes each: three corners and the three neighbours, a `u32` each |

## Checked on

A few dozen parts from FreeCAD's public parts library. The Assembly workbench's joints were written from FreeCAD's source and tried on files made to match it.

## Not read

- binary shapes
- shapes in the older and the add-on assembly workbenches as joints. Assembly4's parts are placed, but don't move
- pictures and textures, TechDraw pages, meshes for FEM, and toolpaths
