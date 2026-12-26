# Zip

Fusion, FreeCAD and 3MF files are zips, and so are the folders people share. `src/core/zip.js` reads them all. The format is [PKWARE's APPNOTE](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT).

- **Only the central directory is trusted.** Sizes in the headers beside the data are often zero, with the real ones after it.
- **Methods:** stored (0), Deflate (8), LZMA (14) and Zstandard (93). Fusion uses the last for nearly everything. Deflate64, bzip2, XZ, PPMd and encrypted entries are refused with a message.
- **ZIP64** is read: past 65,535 entries or 4 GB the real numbers are in a record of their own, found by the locator before the end record. For an entry they are in an extra field, in a fixed order, and **only for the numbers marked** `ffffffff`.
- **Names** are UTF-8 when bit 11 of the flags says so. Otherwise an extra field `7075` can have the name in UTF-8. Failing that, names that are valid UTF-8 are taken so, since macOS and Linux often leave the flag out, and the rest are in code page 437.
- **Times** are local with no zone, to two seconds.
- **LZMA** in a zip has a header of its own: a version (2 bytes), the length of the properties (2), then the properties (`lc`, `lp` and `pb` in one byte, and the size of the dictionary) and the stream.

Opened as a collection, `__MACOSX`, `.DS_Store`, `Thumbs.db` and the like are left out, and a zip inside is opened as a folder, one level deep and up to 256 MB.

Sizes that a file claims aren't trusted with memory: room is made as data comes out.
