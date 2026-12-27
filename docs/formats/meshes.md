# Meshes: STL, 3MF, OBJ, PLY and glTF

These are all public. This page has what unc reads of each, and what real files do that the specifications don't say.

## STL

No official specification. Text is `solid name`, then `facet normal … outer loop vertex … endloop endfacet`. Binary is little-endian:

| At | What |
| --- | --- |
| +0 | 80 bytes of anything |
| +80 | `u32` how many triangles |
| +84 + 50k | triangle k: its normal, 3 floats |
| +96 + 50k | its three corners, 9 floats |
| +132 + 50k | two spare bytes |

- **Telling them apart.** Many binary files start with `solid` as well. A size that is 84 + 50 × count decides, and next a size that is large enough with no `facet normal` near the start. Some programs add bytes at the end.
- **There is no unit.** unc takes millimetres, as slicers do.
- **Normals are ignored.** They are often zero or wrong. The order of the corners counts.
- **Several solids** in a text file are a body each.
- **Colours** are in the two spare bytes, five bits for each channel, in one of two old ways:

| | Coloured when | Red is in |
| --- | --- | --- |
| Materialise Magics: `COLOR=` and four bytes in the header | the top bit is 0. When it is 1 the header's colour counts | the low bits |
| VisCAM and SolidView | the top bit is 1 | the high bits |

The spare bytes are a `u16`. Each channel is five bits over 31: bits 0 to 4, 5 to 9 (always green) and 10 to 14.

Many exporters fill the two bytes with one value throughout. All zeros, all ones, only the top bit or all but it are taken as filler and not as a colour.

Faces and edges aren't in the format. unc finds them from the angles between triangles, up to 400,000 of them.

## 3MF

A zip, by the [3MF Consortium](https://github.com/3MFConsortium/spec_core). `_rels/.rels` says which entry is the root model, usually `3D/3dmodel.model`.

What is read:

- the unit: micron, millimetre (when none is given), centimetre, inch, foot, metre
- objects, components and build items, with their transforms: 12 numbers, for points as rows that multiply **from the left**
- `basematerials` and the materials extension's `colorgroup`
- the production extension: `p:path` leads to an object in another model file. Bambu Studio and OrcaSlicer write every object that way
- `printable="0"` on an item, which leaves it out where there are others

What slicers add, none of it in the specification:

| Entry or attribute | From | What it is |
| --- | --- | --- |
| `Metadata/project_settings.config` | Bambu Studio, OrcaSlicer | JSON, with `filament_colour` |
| `Metadata/Slic3r_PE.config` | PrusaSlicer | the colours, in comments |
| `Metadata/model_settings.config` (`Slic3r_PE_model.config` in PrusaSlicer) | all three | names, which filament each object has, plates, and what a part is for: modifiers, negative volumes and support blockers aren't solid |
| `Metadata/slice_info.config` | Bambu Studio, OrcaSlicer | time and filament for each plate |
| `Metadata/plate_1.png`, `plate_1.gcode` | the same | a picture and the G-code of each plate. A `.gcode.3mf` can have those and no model |
| `paint_color`, `slic3rpe:mmu_segmentation` on a triangle | Bambu Studio, OrcaSlicer, PrusaSlicer | what a triangle is painted with |

**A painted triangle** has a string of hexadecimal digits that is read **from its last digit back**:

```
part():
    d = next digit
    split = d & 3
    if split == 0:
        f = d >> 2
        if f == 3:  f = next digit + 3
        this part has the filament f       (0 is the object's own, 1 the first)
    else:
        part(), split + 1 times
```

So `4` is all filament 1, `8` all filament 2 and `0C` all filament 3. unc gives the triangle the filament that most of its parts have, however large they are. Which corner each part is at isn't read.

Not read: beam lattices, textures, and models that are encrypted (the secure content extension). unc says which of those it is. A model file of more than 256 MB is refused.

## OBJ

By Wavefront, and never formally kept up. unc reads `v`, `f`, `l`, `o`, `g`, `usemtl` and `mtllib`.

- There is no unit. Millimetres are taken.
- `f` can have more than three corners, which are fanned out, and indices can be **negative**, counting back from the last vertex.
- `v x y z r g b` is a colour at each vertex, as scanners and MeshLab write it.
- One `mtllib` line can name several files, and a space inside a name has a backslash before it. Only `Kd`, the diffuse colour, is read from the `.mtl`.
- Every `o` or `g` begins a body.
- Not read: curves and surfaces, textures, normals.

## PLY

The header names the elements and their properties, in ASCII, and the data is `ascii`, `binary_little_endian` or `binary_big_endian`.

- Both sets of type names occur (`uchar` and `uint8`, `float` and `float32`).
- The list of a face's corners is `vertex_indices` or `vertex_index`.
- Colours are whole numbers over their type's largest value, or floats from 0 to 1.
- A file with points and no faces is a point cloud. unc says so and doesn't draw it.

## glTF

[glTF 2.0](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html), as a `.glb` only, through three.js's loader.

- Metres, Y up.
- `COLOR_0` and a material's base colour are in linear light and are turned to sRGB. Textures aren't used.
- Meshes with instances (`EXT_mesh_gpu_instancing`), bones and morph targets are drawn as they stand in the file.
- Points and lines are left out. More than 10 million triangles are refused.
- A `.gltf` with its data in files beside it isn't opened.

## Checked on

The 3MF Consortium's samples, and the test models of tinyobjloader and trimesh.
