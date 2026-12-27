# STEP, IGES and BREP

All three hold finished exact shapes and no history. unc has OpenCascade read them, through [occt-import-js](https://github.com/kovacsv/occt-import-js), and adds what that leaves out. The formats themselves are public: STEP is ISO 10303 (part 21 for the text, AP203, AP214 and AP242 for what is in it), IGES is version 5.3 of its specification, and BREP is [OpenCascade's own](freecad.md#brep-text).

## How it is meshed

Edges and faces are at most 0.2% of the design's size off, and at most 0.5 rad between two pieces. IGES and BREP go the same way.

A STEP file from about 1.5 MB on is [taken apart](../architecture.md#big-step-files) and meshed in pieces side by side.

## Reading STEP text

A file is `HEADER` and `DATA` sections of records: `#12=CIRCLE('',#13,2.5);`. What a reader of its own has to allow for:

- a record that is several kinds at once: `#12=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));`
- records over several lines, comments (`/* */`) anywhere, and strings with a `;` or a `#` in them. A quote inside a string is written twice
- record numbers in any order, with gaps, and references to records that aren't there
- a number can be beyond 32 bits, which OpenCascade doesn't read
- more than one `DATA` section (edition 3). unc leaves such a file to OpenCascade whole

### Letters

Strings are ASCII with escapes, and programs differ in which they use:

| Escape | Means |
| --- | --- |
| `\X2\…\X0\` | UTF-16 in hexadecimal |
| `\X4\…\X0\` | UTF-32 in hexadecimal |
| `\X\hh` | one letter of Latin-1 |
| `\S\c` | the letter 128 above `c` |
| `\\` | a backslash |

They have to be read left to right in one go. Replacing them one kind after another finds escapes in what was an escaped backslash.

### The header

`FILE_NAME` has the time, the author, the organisation, and the two programs: the one that translated the file and the one it came from. `none`, `Unknown` and empty strings are common, and unc leaves them out. For IGES the same is in the global section, the lines with a `G` in column 73, as numbers and counted strings (`5Hhello`).

## Colours

A colour can be on a face, a solid, a shell or a use of a part in an assembly, through a `STYLED_ITEM`. **Later ones win**, and one that overrides another (`OVER_RIDING_STYLED_ITEM`) only counts when a list holds it.

OpenCascade gives colours in linear light. The file has them in sRGB, so they are turned back.

In an assembly OpenCascade loses the colours of single faces, and those of solids that share a part with others.

## Which way is up

**STEP has no way to say.** Every program writes the coordinates it works in: SolidWorks, Inventor and Creo mostly have Y up, and Fusion has either. unc guesses (`src/core/up.js`), from the program and from how much of the flat surface faces along each axis, since things are mostly drawn lying on their largest flat side:

- from SolidWorks, Inventor or Creo: Y up when clearly more of the surface faces along Y than along Z (5% of all of it), else Z up
- from anything else: Z up, unless it is plainly a slab on its edge (40% more facing along Y, and no taller than it is deep)

On a set of public files of which the right way is known, that was wrong for 4 of 52, where "always Z" was wrong for 21. It is a guess, and the viewer needs a way to turn it.

## What is lost

- names of single faces and edges, tolerances, notes and views (PMI), and materials
- wire-only and surface-only parts of a file, where OpenCascade doesn't give them
- a shape OpenCascade can't mesh: it is named in `hiddenBodies`
