// Builds cadmpeg (https://github.com/cadmpeg/cadmpeg) with the functions in
// cadmpeg/, cadmpeg-readers/ and cadmpeg-drawings/ into the modules in
// src/kernels/cadmpeg/, with licences.txt beside them. It takes a good while and much memory, so it is
// apart from build.mjs, and does nothing where they are already there for what is
// in those folders (`--again` builds them all the same). Names of modules build
// only those.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MODULES } from '../src/kernels/cadmpeg-modules.js';
import { stripped } from './build-cadmpeg-strip.mjs';
import { licences } from './cadmpeg-licences.mjs';

// The cadmpeg that each folder is built with. Its published crates lack what it
// added since, so these are commits of its own repository. What writes files stays
// on the one that each export was checked with in other programs, and what reads
// them is on a newer one, which reads far more. Drawings need a newer one still.
const REPOSITORY = 'https://github.com/cadmpeg/cadmpeg.git';
const WRITERS = kit('cadmpeg', '2c36daf973389c48a7a9fb9c4cc3fdb998362642');
const READERS = kit('cadmpeg-readers', '5b8c884aa9220359388fe11798276feb04a5d2d8');
const DRAWINGS = kit('cadmpeg-drawings', '3da832746159163e24334f5f2b19597244b04d57', ['cadmpeg/src/glue.rs', ...['formats', 'memory', 'mend', 'read', 'shape'].map((one) => `cadmpeg-readers/src/${one}.rs`)]);
const KITS = [WRITERS, READERS, DRAWINGS];
const kitOf = (name) => (name.startsWith('write-') ? WRITERS : name === 'read-dwg' ? DRAWINGS : READERS);

const out = fileURLToPath(new URL('../src/kernels/cadmpeg/', import.meta.url));
const target = 'wasm32-unknown-unknown';
const run = (command, given, cwd) => execFileSync(command, given, { cwd, stdio: 'inherit' });

// A folder, its patches, and a hash of all that its modules are made of, with
// what it has of others'.
function kit(folder, commit, shared = []) {
    const here = fileURLToPath(new URL(`../${folder}/`, import.meta.url));
    const patches = readdirSync(`${here}patches`).filter((name) => name.endsWith('.patch')).sort();
    const hash = createHash('sha256').update(commit);
    for (const name of ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', ...patches.map((one) => `patches/${one}`), ...readdirSync(`${here}src`).sort().map((one) => `src/${one}`)]) {
        if (existsSync(here + name)) hash.update(name).update(readFileSync(here + name));
    }
    for (const name of shared) hash.update(name).update(readFileSync(new URL(`../${name}`, import.meta.url)));
    return { here, source: `${here}source/`, commit, patches, made: hash.digest('hex') };
}

const asked = process.argv.slice(2).filter((one) => !one.startsWith('--'));
const again = process.argv.includes('--again') || asked.length > 0;
const featuresOf = (name) => MODULES[name].formats.join(',');
// (What each was made of is kept beside it, for when only some are built.)
const markOf = (name) => `${out}${name}.made`;
const madeOf = (name) => `${kitOf(name).made} ${featuresOf(name)}`;
const names = (asked.length ? asked : Object.keys(MODULES)).filter((name) => again || !existsSync(`${out}${name}.wasm.gz`) || !existsSync(markOf(name)) || readFileSync(markOf(name), 'utf8') !== madeOf(name));
mkdirSync(out, { recursive: true });
for (const name of readdirSync(out)) if (/\.(wasm\.gz|made)$/.test(name) && !MODULES[name.split('.')[0]]) rmSync(out + name);
if (!names.length && existsSync(`${out}licences.txt`)) {
    console.log('src/kernels/cadmpeg/ is up to date');
    process.exit();
}

// cadmpeg as it was at that commit, with the patches that a browser needs.
function fetched({ here, source, commit, patches }) {
    if (!existsSync(`${source}.git`)) {
        mkdirSync(source, { recursive: true });
        run('git', ['init', '--quiet'], source);
    }
    try {
        execFileSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: source, stdio: 'ignore' });
    } catch {
        run('git', ['fetch', '--quiet', '--depth', '1', REPOSITORY, commit], source);
    }
    const patched = createHash('sha256').update(commit);
    for (const name of patches) patched.update(readFileSync(`${here}patches/${name}`));
    const state = patched.digest('hex');
    const mark = `${source}.git/unc-state`;
    // (Checked out only when it changes: Cargo goes by when files were written.)
    if (existsSync(mark) && readFileSync(mark, 'utf8') === state) return;
    run('git', ['checkout', '--quiet', '--force', commit], source);
    for (const name of patches) run('git', ['apply', '--whitespace=nowarn', `${here}patches/${name}`], source);
    writeFileSync(mark, state);
}
// (All are there for the licences, whichever is built.)
for (const one of KITS) fetched(one);

// Its largest parts take 6 GB each to compile.
const jobs = Math.max(1, Math.min(availableParallelism(), Math.floor(totalmem() / 7e9)));
for (const name of names) {
    const { here } = kitOf(name);
    run('cargo', ['build', '--release', '--locked', '--target', target, '--jobs', String(jobs), '--features', featuresOf(name)], here);
    writeFileSync(`${out}${name}.wasm.gz`, gzipSync(stripped(readFileSync(`${here}target/${target}/release/cadmpeg.wasm`)), { level: 9 }));
    writeFileSync(markOf(name), madeOf(name));
    console.log(`src/kernels/cadmpeg/${name}.wasm.gz: ${(statSync(`${out}${name}.wasm.gz`).size / 2 ** 20).toFixed(1)} MB`);
}
const formatsOf = (one) => [...new Set(Object.keys(MODULES).filter((name) => kitOf(name) === one).flatMap((name) => MODULES[name].formats))];
writeFileSync(`${out}licences.txt`, licences(KITS.map((one) => ({ folder: one.here, target, features: formatsOf(one) }))));
