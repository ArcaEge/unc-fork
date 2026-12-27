# G-code

There is no one standard for the G-code of 3D printers: [Marlin](https://marlinfw.org/meta/gcode/) and [RepRap](https://reprap.org/wiki/G-code) document most of it. unc reads it as the path that a nozzle prints, and takes what the slicers say in comments.

## Moves

| Code | |
| --- | --- |
| `G0`, `G1` | a straight move |
| `G2`, `G3` | an arc, clockwise and anticlockwise, about a centre `I`, `J` from its start. One that ends where it starts is a whole circle |
| `G20`, `G21` | inches, millimetres |
| `G90`, `G91` | absolute or relative X, Y and Z |
| `M82`, `M83` | the same for the extruder, E |
| `G92` | sets where it is now. Only its E is used |

- Only a move that pushes filament forward is drawn: with E above where it was, or above 0 when E is relative.
- `G90` and `G91` don't change E here. Slicers set that once and switch the others around it.
- An axis that a move doesn't name stays where it was. X, Y, Z and E start at 0, in millimetres, absolute.
- A comment starts at `;`. Letters can be small or capital, and `G1` can be `G01`.
- Arcs are cut every 7.5°. Z changes evenly along one.
- Line numbers (`N12`) and checksums (`*34`), which a print server adds, are taken off.
- After 1.5 million printing moves the rest is left out.

## What slicers write

| | PrusaSlicer | OrcaSlicer | Bambu Studio | Cura | Simplify3D |
| --- | --- | --- | --- | --- | --- |
| new layer | `;LAYER_CHANGE` | `;LAYER_CHANGE` | `; CHANGE_LAYER` | `;LAYER:` | `; layer 2, Z = 0.4` |
| kind of move | `;TYPE:` | `;TYPE:` or `; FEATURE:` | `; FEATURE:` | `;TYPE:` | `; feature` |

A file can have two kinds of layer mark, so each kind is counted by itself. Without any, a layer is a rise of at least 0.05 mm between printing moves. That way a spiral vase isn't thousands of layers.

The names of the kinds differ too: Cura's `WALL-OUTER`, PrusaSlicer's `External perimeter` and Bambu Studio's `Outer wall` are the same.

The summary (time, filament, layer height) is at the start in some and at the end in others.

## Not read

Milling and laser G-code opens, but has no extruder, so there is nothing to draw. Firmware macros and tool changes aren't followed, and arcs with a radius (`R`) aren't read.
