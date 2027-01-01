// Builds cadmpeg (https://github.com/cadmpeg/cadmpeg) with the functions in
// cadmpeg/, cadmpeg-readers/ and cadmpeg-drawings/ into the modules in
// src/kernels/cadmpeg/, with licences.txt beside them. It takes a good while and
// much memory, so it is apart from build.mjs, and does nothing where they are
// already there for what they are made of (`--again` builds them all the same).
// Names of modules build only those.
//
// GitHub makes each module on a machine of its own (.github/workflows/release.yml):
// - `--list` says which there are to build, and the hashes to keep them by
// - `--alone`, with names, leaves the licences for when all are there
// - `--gathered` builds none: it fails unless all are there, and adds the licences
// - `--check` only sees whether the patches apply and the Rust compiles

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MODULES } from '../src/kernels/cadmpeg-modules.js';
import { licences } from './cadmpeg-licences.mjs';
import { built, fetched, target } from './cadmpeg-module.mjs';

// The cadmpeg that each folder is built with. Its published crates lack what it
// added since, so these are commits of its own repository. What writes files stays
// on the one that each export was checked with in other programs, and what reads
// them is on a newer one, which reads far more. Drawings need a newer one still.
const WRITERS = kit('cadmpeg', '2c36daf973389c48a7a9fb9c4cc3fdb998362642');
const READERS = kit('cadmpeg-readers', '5b8c884aa9220359388fe11798276feb04a5d2d8');
const DRAWINGS = kit('cadmpeg-drawings', '3da832746159163e24334f5f2b19597244b04d57');
const KITS = [WRITERS, READERS, DRAWINGS];
const kitOf = (name) => (name.startsWith('write-') ? WRITERS : name === 'read-dwg' ? DRAWINGS : READERS);

const out = fileURLToPath(new URL('../src/kernels/cadmpeg/', import.meta.url));

// A folder of ours and the cadmpeg it is built with.
function kit(folder, commit) {
    const here = fileURLToPath(new URL(`../${folder}/`, import.meta.url));
    const patches = readdirSync(`${here}patches`).filter((name) => name.endsWith('.patch')).sort();
    return { folder, here, source: `${here}source/`, commit, patches };
}

// The files that every module of a folder is made of: its own, and those of other
// folders that its Rust names by their path.
function filesOf({ here }) {
    const rust = readdirSync(`${here}src`).sort().map((name) => `src/${name}`);
    for (const name of rust) {
        for (const [, path] of readFileSync(here + name, 'utf8').matchAll(/^#\[path = "(.+)"\]/gm)) {
            const shared = posix.join(posix.dirname(name), path);
            if (!rust.includes(shared)) rust.push(shared);
        }
    }
    return ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', '.cargo/config.toml', ...rust].filter((name) => existsSync(here + name));
}

// A folder's patches that can change a module with those formats: all but those to
// nothing but other formats' codecs. (A lock file may have a crate need more than
// it does here, never less.)
function patchesOf({ here, patches }, formats) {
    const [manifest, lock] = ['Cargo.toml', 'Cargo.lock'].map((name) => (existsSync(here + name) ? readFileSync(here + name, 'utf8') : ''));
    const needs = new Map([...manifest.matchAll(/^(\w+) = \[(.*)\]/gm)].map(([, feature, list]) => [feature, [...list.matchAll(/"(?:dep:)?([^"]+)"/g)].map(([, one]) => one)]));
    for (const one of lock.split('[[package]]').slice(1)) {
        const [, name] = one.match(/^name = "(.+)"/m);
        const list = one.match(/^dependencies = \[([^\]]*)\]/m)?.[1] || '';
        needs.set(name, [...needs.get(name) || [], ...[...list.matchAll(/"([^" ]+)/g)].map(([, needed]) => needed)]);
    }
    const has = new Set(formats);
    for (const one of has) for (const needed of needs.get(one) || []) has.add(needed);
    return patches.filter((name) => {
        const changed = [...readFileSync(`${here}patches/${name}`, 'utf8').matchAll(/^(?:---|\+\+\+) [ab]\/(.+)/gm)].map(([, file]) => file.match(/^crates\/(cadmpeg-codec-[^/]+)\//)?.[1]);
        return !changed.length || changed.some((codec) => !codec || has.has(codec));
    });
}

const hashOf = (...parts) => parts.reduce((hash, part) => hash.update(createHash('sha256').update(part).digest()), createHash('sha256')).digest('hex');
const beside = (name) => readFileSync(new URL(name, import.meta.url));

// A hash of all that a module is made of.
function madeOf(name) {
    const one = kitOf(name);
    const { formats } = MODULES[name];
    const files = [...filesOf(one), ...patchesOf(one, formats).map((patch) => `patches/${patch}`)];
    return hashOf(one.commit, formats.join(','), beside('cadmpeg-module.mjs'), ...files.flatMap((file) => [file, readFileSync(one.here + file)]));
}

const given = new Set(process.argv.slice(2).filter((one) => one.startsWith('--')));
const asked = process.argv.slice(2).filter((one) => !one.startsWith('--'));
const again = given.has('--again') || asked.length > 0;
const all = Object.keys(MODULES);
// (What each was made of is kept beside it, for when only some are built.)
const markOf = (name) => `${out}${name}.made`;
const isThere = (name, ending, made) => existsSync(`${out}${name}.${ending}`) && existsSync(markOf(name)) && readFileSync(markOf(name), 'utf8') === made;
const names = (asked.length ? asked : all).filter((name) => again || !isThere(name, 'wasm.gz', madeOf(name)));
const allMade = hashOf(beside('cadmpeg-licences.mjs'), ...all.flatMap((name) => [name, madeOf(name)]));

// As a job's outputs are written.
if (given.has('--list')) {
    console.log(`modules=${JSON.stringify(names.map((name) => ({ name, folder: kitOf(name).folder, made: madeOf(name) })))}\nall=${allMade}`);
    process.exit();
}

// Its largest parts take 6 GB each to compile.
const jobs = Math.max(1, Math.min(availableParallelism(), Math.floor(totalmem() / 7e9)));
const formatsOf = (one, some = all) => [...new Set(some.filter((name) => kitOf(name) === one).flatMap((name) => MODULES[name].formats))];
if (given.has('--check')) {
    for (const one of KITS.filter((each) => formatsOf(each, names).length)) {
        fetched(one);
        execFileSync('cargo', ['check', '--locked', '--target', target, '--jobs', String(jobs), '--features', formatsOf(one, names).join(',')], { cwd: one.here, stdio: 'inherit' });
    }
    process.exit();
}

if (given.has('--gathered') && names.length) {
    console.error(`not there, or made of something else: ${names.join(', ')}`);
    process.exit(1);
}
mkdirSync(out, { recursive: true });
for (const name of readdirSync(out)) if (/\.(wasm\.gz|made)$/.test(name) && name !== 'licences.made' && !MODULES[name.split('.')[0]]) rmSync(out + name);
if (!names.length && isThere('licences', 'txt', allMade)) {
    console.log('src/kernels/cadmpeg/ is up to date');
    process.exit();
}

// (All are there for the licences, whichever is built.)
const alone = given.has('--alone');
for (const one of KITS) if (!alone || formatsOf(one, names).length) fetched(one);
for (const name of names) {
    writeFileSync(`${out}${name}.wasm.gz`, gzipSync(built(kitOf(name), MODULES[name].formats, jobs), { level: 9 }));
    writeFileSync(markOf(name), madeOf(name));
    console.log(`src/kernels/cadmpeg/${name}.wasm.gz: ${(statSync(`${out}${name}.wasm.gz`).size / 2 ** 20).toFixed(1)} MB`);
}
if (!alone) {
    writeFileSync(`${out}licences.txt`, licences(KITS.map((one) => ({ folder: one.here, target, features: formatsOf(one) }))));
    writeFileSync(markOf('licences'), allMade);
}
