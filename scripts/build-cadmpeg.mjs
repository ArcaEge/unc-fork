// Builds cadmpeg (https://github.com/cadmpeg/cadmpeg) with the functions in
// cadmpeg/ into the modules in src/kernels/cadmpeg/, with licences.txt beside
// them. It takes a good while and much memory, so it is apart from build.mjs,
// and does nothing where they are already there for what is in cadmpeg/
// (`--again` builds them all the same). Names of modules build only those.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MODULES } from '../src/kernels/cadmpeg-modules.js';
import { stripped } from './build-cadmpeg-strip.mjs';
import { licences } from './cadmpeg-licences.mjs';

// The cadmpeg that is built. Its published crates lack the readers it added
// since, so this is a commit of its own repository.
const REPOSITORY = 'https://github.com/cadmpeg/cadmpeg.git';
const COMMIT = '2c36daf973389c48a7a9fb9c4cc3fdb998362642';

const here = fileURLToPath(new URL('../cadmpeg/', import.meta.url));
const source = `${here}source/`;
const out = fileURLToPath(new URL('../src/kernels/cadmpeg/', import.meta.url));
const target = 'wasm32-unknown-unknown';
const run = (command, given, cwd) => execFileSync(command, given, { cwd, stdio: 'inherit' });

const patches = readdirSync(`${here}patches`).filter((name) => name.endsWith('.patch')).sort();
const hash = createHash('sha256').update(COMMIT);
for (const name of ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', ...patches.map((one) => `patches/${one}`), ...readdirSync(`${here}src`).sort().map((one) => `src/${one}`)]) {
    if (existsSync(here + name)) hash.update(name).update(readFileSync(here + name));
}
const made = hash.digest('hex');
const asked = process.argv.slice(2).filter((one) => !one.startsWith('--'));
const again = process.argv.includes('--again') || asked.length > 0;
const featuresOf = (name) => [`${name.split('-')[0]}s`, ...MODULES[name].formats].join(',');
// (What each was made of is kept beside it, for when only some are built.)
const markOf = (name) => `${out}${name}.made`;
const madeOf = (name) => `${made} ${featuresOf(name)}`;
const names = (asked.length ? asked : Object.keys(MODULES)).filter((name) => again || !existsSync(`${out}${name}.wasm.gz`) || !existsSync(markOf(name)) || readFileSync(markOf(name), 'utf8') !== madeOf(name));
mkdirSync(out, { recursive: true });
for (const name of readdirSync(out)) if (/\.(wasm\.gz|made)$/.test(name) && !MODULES[name.split('.')[0]]) rmSync(out + name);
if (!names.length && existsSync(`${out}licences.txt`)) {
    console.log('src/kernels/cadmpeg/ is up to date');
    process.exit();
}

// cadmpeg as it was at that commit, with the patches that a browser needs.
if (!existsSync(`${source}.git`)) {
    mkdirSync(source, { recursive: true });
    run('git', ['init', '--quiet'], source);
}
try {
    execFileSync('git', ['cat-file', '-e', `${COMMIT}^{commit}`], { cwd: source, stdio: 'ignore' });
} catch {
    run('git', ['fetch', '--quiet', '--depth', '1', REPOSITORY, COMMIT], source);
}
const patched = createHash('sha256').update(COMMIT);
for (const name of patches) patched.update(readFileSync(`${here}patches/${name}`));
const state = patched.digest('hex');
const stateMark = `${source}.git/unc-state`;
// (Checked out only when it changes: Cargo goes by when files were written.)
if (!existsSync(stateMark) || readFileSync(stateMark, 'utf8') !== state) {
    run('git', ['checkout', '--quiet', '--force', COMMIT], source);
    for (const name of patches) run('git', ['apply', '--whitespace=nowarn', `${here}patches/${name}`], source);
    writeFileSync(stateMark, state);
}

// Its largest parts take 6 GB each to compile.
const jobs = Math.max(1, Math.min(availableParallelism(), Math.floor(totalmem() / 7e9)));
for (const name of names) {
    run('cargo', ['build', '--release', '--locked', '--target', target, '--jobs', String(jobs), '--features', featuresOf(name)], here);
    writeFileSync(`${out}${name}.wasm.gz`, gzipSync(stripped(readFileSync(`${here}target/${target}/release/cadmpeg.wasm`)), { level: 9 }));
    writeFileSync(markOf(name), madeOf(name));
    console.log(`src/kernels/cadmpeg/${name}.wasm.gz: ${(statSync(`${out}${name}.wasm.gz`).size / 2 ** 20).toFixed(1)} MB`);
}
writeFileSync(`${out}licences.txt`, licences(here, target, [...new Set(Object.values(MODULES).flatMap(({ formats }) => formats))]));
