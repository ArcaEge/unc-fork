# Onshape

Onshape has no files. A document lives on its servers, and what comes out is either an export, such as [Parasolid](parasolid.md) or [STEP](step.md), or what its web API gives. **unc has no reader for the API**: it takes a server with keys, so a project that has one can add a [plugin](../plugins.md). This page is what is known about what the API sends, for whoever writes that.

Most of it is from Onshape's public API description and its client libraries, and only part was seen to hold in real answers. Take it as less certain than the pages on files.

- **Addresses.** `/documents/<document>/<w|v|m>/<id>/e/<tab>`. Every id is 24 hexadecimal digits. `w` is a workspace, which changes, and `v` a version and `m` a microversion, which never do. What is read from those two can be kept for good.
- **Access.** Every call has to be signed in, for public documents too, and counts towards the account's limits.
- **Lengths** are in metres and angles in radians.

## Meshes: `tessellatedfaces`

A list of bodies, each with an `id`, `faces`, and sometimes a `name` and a `color`. A face has an `id`, sometimes a `color`, and `facets`, each with three `vertices` and three `vertexNormals`.

- A point is `[x, y, z]` or `{x, y, z}`, depending on the version of the API.
- A colour is red, green, blue and alpha as four bytes in base64, a list of numbers up to 255, or `{red, green, blue}`.
- `rollbackBarIndex` gives the part as it was after that many features.
- Edges are where two faces meet. Another call gives them by themselves.

## Exact shapes: `bodydetails`

Each body has faces with a `surface` and `loops`, and edges with a `curve` and their start, middle and end point. A loop is a list of `coedges`, each an edge's id and an `orientation`. Loops run anticlockwise about the outward normal.

Planes, cylinders, cones, spheres and tori come with their numbers. **Splines come without theirs.** Those can be had by running FeatureScript, read-only, with `evApproximateBSplineSurface` and `evApproximateBSplineCurve`. A periodic one has one knot more than it has control points.

## Assemblies

`rootAssembly` has `instances`, `occurrences` and features, and `subAssemblies` the same for those inside it. An occurrence has a `path`, the ids of the instances from the outside in, and a `transform` of 16 numbers **row by row**, which is in the whole assembly and not in the one around it. `hidden` is on the occurrence.

Mates are features with a type and a coordinate system on each side. Relations tie two of them: a gear by a ratio, a rack and a screw by the travel **for one whole turn**, and a linear one by a ratio. Whether a gear's ratio is positive when both turn the same way wasn't confirmed.

## Which way is up

Z, by the planes a new document starts with.
