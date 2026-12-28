// Reads SolidWorks parts (.SLDPRT) into the same shape of design as the
// Fusion and FreeCAD readers, so a page can show them all in the same
// viewer.
//
// SolidWorks' own format is closed, but since SolidWorks 2015 a file is a
// run of named sections, each compressed with plain deflate. Every section
// starts with the bytes 14 00 06 00 08 00, then a checksum, a u32 nobody
// needs here, the compressed size, the unpacked size and the length of the
// name, then the name (each byte with its two halves swapped) and the data.
// For a part, these sections are read:
//
// - Contents/DisplayLists: the meshes SolidWorks draws the part with, kept
//   so the file opens quickly. Each face is a list of triangle-strip lengths
//   followed by its corners and their normals, in metres. The appearances
//   (colours and finishes) applied to the part come before the faces, and
//   those applied to faces after the faces they cover.
// - swXmlContents/KeyWords: an XML list of the part's features and sketches,
//   with each one's dimensions, which becomes the history.
// - Contents/Config-0-ResolvedFeatures: the features in full, of which only the
//   sketches' points, curves and planes are read (sketches.js).
// - PreviewPNG: the picture SolidWorks shows in Windows Explorer, used for
//   drawings, which hold no shapes of their own.
//
// An assembly keeps a copy of each of its parts' meshes, once, in the same form,
// in FaceTessellations/…, with FaceTessellations/Directory saying which
// component's are where. swXmlContents/COMPINSTANCETREE gives each
// component's part, position and whether it is hidden, and the assembly's
// own DisplayLists names each component's appearance.
//
// An appearance is named by the file of SolidWorks' library it comes from
// ("polished bronze.p2m"), which is on the computer that made the part, not
// in the file. So its colour is an approximation, from the name.
//
// Older files (SolidWorks 2014 and before) are OLE compound documents laid
// out quite differently. cadmpeg is tried on those, and on a part that has no
// meshes saved in it.

import { orWithCadmpeg } from '../../core/instead.js';
import { readPreviewImage } from './info.js';
import { readSolidWorksFile } from './part.js';

export const solidworks = {
    id: 'solidworks',
    extensions: {
        '.sldprt': { label: 'SolidWorks', tier: 'native' },
        '.sldasm': { label: 'SolidWorks', tier: 'assembly' },
        // A drawing has no shapes of its own, only the picture saved in it.
        '.slddrw': { label: 'SolidWorks', tier: 'picture' },
    },
    async open({ buffer, extension, name }, ctx) {
        if (extension === '.slddrw') return { kind: 'picture', picture: await readPreviewImage(buffer) };
        return orWithCadmpeg(() => readSolidWorksFile(buffer, { part: ctx.sibling, status: ctx.progress }), ctx, { buffer, name, format: 'sldprt', label: 'SolidWorks' });
    },
};
