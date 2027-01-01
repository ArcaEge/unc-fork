# Other people's work in unc

unc is GPL-3.0 (see LICENSE). These parts came from elsewhere.

**earcut** (`crates/geometry/src/earcut.rs`, a port to Rust of mapbox/earcut 2.2), ISC licence:

> Copyright (c) 2016, Mapbox
>
> Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

**ruzstd** (compiled into `src/kernels/unc.wasm`), MIT:

> Copyright (c) 2019 Moritz Borcherding
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

**cadmpeg** (compiled into the modules in `src/kernels/cadmpeg/`, with the changes in the `patches/` of `cadmpeg/`, `cadmpeg-readers/` and `cadmpeg-drawings/`), Apache License 2.0, https://github.com/cadmpeg/cadmpeg. Its licence, and those of the crates it is built with, are in `src/kernels/cadmpeg/licences.txt`, which the build writes.

**fzstd** (a dependency, licence in its own package), MIT, Copyright (c) 2020 Arjun Barrett.

**Parasolid's base schema** (`src/kernels/parasolid-schema.js`): the field list of the published schema 13006, taken from the copy in the MIT-licensed ps-parser project.

**SolidWorks' sketches** (`src/formats/solidworks/sketches.js` and the sketches in `docs/formats/solidworks.md`): how a sketch's records are laid out was first read in the format notes of the [cadmpeg](https://github.com/cadmpeg/cadmpeg) project (`docs/formats/sldprt.md`, CC BY 4.0), then checked on files and written here in other words. None of its code is used.

**FreeCAD's material list** (`src/formats/freecad/materials.js`): names and densities from the material cards in the FreeCAD repository.

**JT** (`src/formats/jt/`): the data structures of the JT format are those of Siemens' "JT File Format Reference Version 10.0", © Siemens Product Lifecycle Management Software Inc., whose terms let software read and show JT files. What differs in versions 8 and 9 was checked against [FerroJT](https://github.com/jriegel/FerroJT) (MIT or Apache-2.0). None of its code is used. JT is a trademark of Siemens.

**occt-import-js** isn't part of the package. It is OpenCascade compiled to WebAssembly, LGPL-2.1, and is fetched from `occtBase` when a FreeCAD, STEP, IGES or BREP file is opened.
