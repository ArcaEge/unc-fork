# Building and releasing

You need Node 20 or later and Rust through [rustup](https://rustup.rs), which picks the version and the WebAssembly target from `rust-toolchain.toml`.

```sh
npm install
npm run build     # crates/ and the cadmpeg folders -> src/kernels/unc.wasm and cadmpeg/*.wasm.gz
npm test          # the layout checks, then the tests
cargo test        # the Rust's own tests
npm pack          # arcaege-unc-<version>.tgz
```

The modules aren't in git, so build them once after cloning and again after changing any Rust.

cadmpeg takes long the first time: two hours or more on four cores, and up to 12 GB of memory. What writes files (`cadmpeg/`) and what reads them (`cadmpeg-readers/`, and `cadmpeg-drawings/` for DWG) are modules that are each only built again when something they are made of changes: a patch to one format's reader builds only the modules with that format, and most other changes to a folder build all of its modules. `node scripts/build-cadmpeg.mjs write-step` builds only the modules it names. What Cargo leaves in a folder's `target` has the names of its functions, to see what makes a module large. To move one to a newer cadmpeg, change its commit in `scripts/build-cadmpeg.mjs`, delete the folder's `Cargo.lock`, build, and commit the new lock file.

## On GitHub

The Build workflow (`.github/workflows/release.yml`) runs for every push to `main`, every version tag and every pull request. It makes each cadmpeg module in a job of its own, all at once, and then one package of them. It takes the list from `src/kernels/cadmpeg-modules.js`, so a new module needs no change to the workflow.

The built modules are kept, and a run builds only those that changed since. GitHub drops what no run has used for seven days, and then the next run builds them all. Where a module fails, the rest are kept, so running the failed job again is enough. No package is made unless every module is there.

A pull request that changes some of them doesn't build them, since `main` couldn't use what it built. It only checks that the patches apply and the Rust compiles, and makes no package. Any other pull request makes one from the modules that `main` kept.

## Checking against real files

The tests use small files made in code. For the rest, keep a folder of real designs outside the repo and compare before and after a change:

```sh
npm run snapshot -- ~/samples --write     # before
npm run snapshot -- ~/samples             # after: lists what changed
```

## Releasing

The package is [`@arcaege/unc`](https://www.npmjs.com/package/@arcaege/unc) on npm.

1. Set the new version in `package.json`, `src/version.js` and `Cargo.toml` (under `[workspace.package]`), then run `npm install` and `npm run build` so the lock files follow. `npm run check` fails if they disagree.
2. Commit that to `main`.
3. If `cadmpeg/`, `cadmpeg-readers/` or `cadmpeg-drawings/` changed, wait for that commit's build to end, so that the tag finds the modules it kept and doesn't build them too.
4. Push a tag, `v` and the version: `git tag v0.2.0 && git push origin v0.2.0`.

The Build workflow then builds and publishes that version. It doesn't run the tests, so run `npm test` and `cargo test` before you push. A tag whose version is already on npm publishes nothing, and a tag that doesn't match `package.json` fails.

There is no npm token. The package's settings on npmjs.com name this repository's `release.yml` as its trusted publisher, with `npm publish` allowed ([how that works](https://docs.npmjs.com/trusted-publishers/)). If the workflow file is ever renamed, or the repository moves, change it there too.
