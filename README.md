# unc

> [!WARNING]
> this is entirely vibecoded, do with that what you will. no promises on quality, I just needed a quick tool

UNified CAD file parsing library

Give it a CAD file and it gives back what is in it, ready to draw: meshes, the assembly and its joints, sketches, the timeline (with rollback) and measurements. It runs in the browser and in Node, and draws nothing itself.

```js
import { createUnc } from '@arcaege/unc';

const unc = createUnc();
const design = await unc.open('/files/bracket.f3d', { onProgress: console.log });
// or a file someone picked: await unc.open(input.files[0])

for (const component of design.components) {
    for (const body of component.bodies) draw(body.triangles, body.normals, body.color);
}
```

| Files | What comes out |
| --- | --- |
| Fusion `.f3d` `.f3z` | bodies, components, sketches, timeline, rollback, joints |
| FreeCAD `.FCStd` | bodies, sketches, features, rollback, joints |
| SolidWorks `.SLDPRT` `.SLDASM` `.SLDDRW` | bodies, assemblies, mates, sketches, features, rollback; a drawing's saved picture |
| STEP, IGES, BREP | bodies and the assembly tree |
| Parasolid `.x_t` `.x_b` | bodies and the assembly tree |
| Inventor, CATIA, NX, Creo, Solid Edge, Rhino, SketchUp, Alibre Design, IronCAD, Shapr3D, SolidCraft, ACIS, eDrawings, OpenUSD and others, through [cadmpeg](https://github.com/cadmpeg/cadmpeg) | bodies and the assembly tree, as far as cadmpeg reads each ([which](docs/formats.md#other-cad-programs-through-cadmpeg)) |
| STL, 3MF, OBJ, PLY, glTF `.glb`, 3DXML | meshes, with colours where there are any |
| JT | meshes and the assembly tree, with colours |
| DWG, DXF, G-code | each layer's lines, a DWG's solids, and toolpaths |
| `.zip` | the files in it, each opened by its own reader |

Bodies of any of them can be saved as STEP, IGES, Parasolid, SolidWorks, Fusion, FreeCAD, Rhino, SolidCraft, OpenUSD, 3MF or STL.

Every kind of file is a plugin in its own folder, and you can add your own.

## Install

```sh
npm install @arcaege/unc
```

## Docs

- [Using unc](docs/using-unc.md): opening files and what a design holds
- [Writing a plugin](docs/plugins.md): adding a kind of file
- [The file types](docs/formats.md): what is read from each, and what isn't
- [How it fits together](docs/architecture.md)
- [Building and releasing](docs/building.md)

## Licence

GPL-3.0. [NOTICES.md](NOTICES.md) lists the parts that came from elsewhere.
