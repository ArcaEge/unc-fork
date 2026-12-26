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

It is written by a machine: every value is in an attribute, and there is no text between tags. Each `Object` in `ObjectData` has `Properties`, each a `Property` with a `name`, a `type` and one element with the value.

| Property type | Its value |
| --- | --- |
| `App::PropertyLength` and other numbers | `Float` or `Integer`, `value` |
| `App::PropertyPlacement` | `Px`, `Py`, `Pz` and a quaternion `Q0`, `Q1`, `Q2`, `Q3`, with **`Q3` the real part** |
| `App::PropertyLink`, `LinkSub`, `XLink` | the name of the object, the names of its faces or edges, for an `XLink` the other file too |
| `App::PropertyEnumeration` | a number. The names are only there for an enumeration an add-on made, so the others need a list in the reader |
| `Part::PropertyPartShape` | `file`, the entry with the shape |
| `App::PropertyExpressionEngine` | which properties are worked out, and from what |

## What is drawn

- A `PartDesign::Body` is one body. Its shape is that of its `Tip`, and features after the tip are kept in the file but not shown. The features inside it are its history, not more bodies.
- Any other object with a 3D shape outside a body is a body too.
- `App::Part` and assemblies place what is in them, one inside another.
- `App::Link` shows another object in another place. Its placement takes the **place of** the target's, unless `LinkTransform` is set, and then it is added to it. A link can lead into another file, which has to be beside this one.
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

Limits count from where the two coordinate systems coincide. unc counts from where the parts are drawn, and takes the difference off.

## BREP text

OpenCascade documents this in ["BREP Format"](https://dev.opencascade.org/doc/overview/html/specification__brep_format.html). It is tables, each after its name and a count: `Locations`, `Curve2ds`, `Curves`, `Polygon3D`, `PolygonOnTriangulations`, `Surfaces`, `Triangulations`, `TShapes`.

- Curves: 1 line, 2 circle, 3 ellipse, 4 parabola, 5 hyperbola, 6 Bézier, 7 B-spline, 8 trimmed, 9 offset.
- Surfaces: 1 plane, 2 cylinder, 3 cone, 4 sphere, 5 torus, 6 extrusion, 7 revolution, 8 Bézier, 9 B-spline, 10 trimmed, 11 offset.
- **Shapes are numbered from the end.** The first that is written has the highest number.
- A periodic B-spline has to be unrolled as OpenCascade does it, or its ends don't meet.
- A coordinate system can be left-handed. The surface then faces the other way.
- A wire can list its edges in any order.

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
| after them | the triangles, 24 bytes each: three corners and the three neighbours |

## Checked on

A few dozen parts from FreeCAD's public parts library. The Assembly workbench's joints were written from FreeCAD's source and tried on files made to match it.

## Not read

- binary shapes
- shapes in the older and the add-on assembly workbenches as joints. Assembly4's parts are placed, but don't move
- pictures and textures, TechDraw pages, meshes for FEM, and toolpaths
