# Zip

Fusion, FreeCAD and 3MF files are zips, and so are the folders people share. `src/core/zip.js` reads them all. The format is [PKWARE's APPNOTE](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT).

- **Only the central directory is trusted.** Sizes in the headers beside the data are often zero, with the real ones after it.
- **Reading it:** look back from the end of the file, up to 65,557 bytes, for `50 4b 05 06`. From there +10 is a `u16` with how many entries there are, and +16 a `u32` with where the directory starts. Each entry there is:

| At | Type | What |
| --- | --- | --- |
| +0 | `u32` | `50 4b 01 02` |
| +8 | `u16` | flags: bit 0 encrypted, bit 11 the name is UTF-8 |
| +10 | `u16` | method |
| +12, +14 | `u16` | time (hours from bit 11, minutes from bit 5, seconds / 2), date (years since 1980 from bit 9, month from bit 5, day) |
| +16 | `u32` | CRC-32 |
| +20, +24 | `u32` | packed and unpacked size |
| +28, +30, +32 | `u16` | how long the name, the extra field and the comment are |
| +42 | `u32` | where the entry's own header is, `h` |
| +46 | | the name, the extra field, the comment, then the next entry |

  The data starts at `h` + 30 + the `u16` at `h` + 26 + the `u16` at `h` + 28. Those two can differ from the lengths in the directory.

- **Methods:** stored (0), Deflate (8), LZMA (14) and Zstandard (93). Fusion uses the last for nearly everything. Deflate64, bzip2, XZ, PPMd and encrypted entries are refused with a message.
- **ZIP64** is read: past 65,535 entries or 4 GB the real numbers are in a record of their own, found by the locator before the end record: `50 4b 06 07` 20 bytes before it, with the record's place as a `u64` at +8. In the record (`50 4b 06 06`), +32 is a `u64` with how many entries there are and +48 where the directory starts. For an entry they are in the extra field with the id 1, as `u64`, in a fixed order (unpacked size, packed size, place), and **only for the numbers marked** `ffffffff`.
- **Names** are UTF-8 when bit 11 of the flags says so. Otherwise an extra field `7075` can have the name in UTF-8, after a byte and a CRC of 4 bytes. (Each extra field is a `u16` id, a `u16` length and its data.) Failing that, names that are valid UTF-8 are taken so, since macOS and Linux often leave the flag out, and the rest are in code page 437.
- **Times** are local with no zone, to two seconds.
- **LZMA** in a zip has a header of its own: a version (2 bytes), the length of the properties (2), then the properties (`lc`, `lp` and `pb` in one byte, and the size of the dictionary) and the stream.

Opened as a collection, `__MACOSX`, `.DS_Store`, `Thumbs.db` and the like are left out, and a zip inside is opened as a folder, one level deep and up to 256 MB.

Sizes that a file claims aren't trusted with memory: room is made as data comes out.
