# Working on unc

unc reads CAD files and hands back meshes, assemblies, timelines and measurements. It is plain ES modules plus Rust compiled to WebAssembly, and draws nothing. The site that uses it does all the drawing and wording.

## Commands

```sh
npm install
npm run build                      # Rust -> src/kernels/**/*.wasm (not in git: build it first; cadmpeg takes two hours or more once)
npm test                           # layout checks, then node --test
npm run check                      # the layout checks alone
cargo test                         # the Rust's own tests
npm run snapshot -- <folder>       # compare results on real files, see docs/building.md
```

After changing anything in `crates/`, run `npm run build` before testing.

GitHub only builds what is pushed and runs no tests, so run `npm test` and `cargo test` before every push.

Commits have Arca as author and committer (`git log --author=Arca -1` shows the name and address to use), and Claude as co-author, with a `Co-Authored-By` line at the end of the message.

## Where things are

- `src/index.js`: `createUnc`, `open`, and the list of formats
- `src/formats/<name>/`: one kind of file each; `index.js` is the plugin
- `src/core/`, `src/kernels/`, `src/assembly/`, `src/measure/`, `src/occt/`: shared
- `crates/`: the Rust; `crates/wasm` is what JavaScript calls
- `cadmpeg/`: cadmpeg as modules of its own, for most exports
- `cadmpeg-readers/`: the same of a newer cadmpeg, for other CAD programs' files
- `cadmpeg-drawings/`: the same of a newer one still, for DWG
- `types/`: the public types, written by hand
- `docs/architecture.md` explains how these fit together

## Rules

- **A format never imports another format.** Put shared code in `core/`, or use `ctx.read(id, ...)` for a file inside a file. `npm run check` enforces this.
- **Files used by a `*worker.js` have only relative imports.** Import maps don't work in workers.
- **No page code.** No DOM, no HTML and no status wording. Report progress as `{ stage, ... }` events. Error messages are the end of the sentence "Couldn't preview this file: …", in lower case, for a person who doesn't know the format.
- **Keep results the same to the last bit** unless changing them is the point. Don't reorder sums, swap `Math.hypot` for `Math.sqrt`, or replace the Rust `js` helpers with `std` ones. Take a snapshot before and compare after.
- **Kept faces must not go stale.** Meshing a Fusion face from anything new? Add it to `key_of` in `crates/fusion/src/jobs.rs`, and to `Recipe` there if it comes from the surface.
- **Files are untrusted.** Check counts and offsets before using them, skip a record that doesn't parse, and never let a file decide a loop or an allocation without a limit.
- Units inside unc are centimetres, except `meshExactPart`, which takes metres.
- Service-specific formats that need a server (Onshape, for one) are plugins in the project that has that server, not here.

## When you change something

- Changed what `open` gives back, or the plugin interface: update `types/`, `docs/using-unc.md` or `docs/plugins.md`.
- Added or changed a format: update `docs/formats.md` and the table in `README.md`, and add a test with a file made in `test/files.js`.
- Learned how a closed format works: write it as a comment beside the code that reads it.

Never add real CAD files to the repo, or anything from one (names, ids, paths) to code, comments, tests or commit messages. Tests make their own files.

The package is `@arcaege/unc` on npm. Don't publish it yourself: a version tag does that, as `docs/building.md` describes.

## Style

Four spaces, single quotes, semicolons. Comments are full sentences saying why, or how a format is laid out. No build step for the JavaScript, so nothing browsers can't run as it is.
