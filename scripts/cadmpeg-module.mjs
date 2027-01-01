// How one module of cadmpeg is made: its source, what Cargo is told, and what is
// taken off after. The hash that a module is kept by has all of this file in it
// (build-cadmpeg.mjs), so any change here builds every module again. What doesn't
// change a module belongs elsewhere.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const REPOSITORY = 'https://github.com/cadmpeg/cadmpeg.git';
export const target = 'wasm32-unknown-unknown';
const run = (command, given, cwd) => execFileSync(command, given, { cwd, stdio: 'inherit' });

// cadmpeg as it was at that commit, with the patches that a browser needs.
export function fetched({ here, source, commit, patches }) {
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

// A module with those formats, of a folder whose source is there.
export function built({ here }, formats, jobs) {
    run('cargo', ['build', '--release', '--locked', '--target', target, '--jobs', String(jobs), '--features', formats.join(',')], here);
    return stripped(readFileSync(`${here}target/${target}/release/cadmpeg.wasm`));
}

// A WebAssembly module without its custom sections: the names of its functions,
// which take a third of its size, and what made it. (They are left in what Cargo
// builds, to see what makes a module large.)
function stripped(bytes) {
    const kept = [bytes.subarray(0, 8)];
    for (let at = 8; at < bytes.length;) {
        const from = at;
        const id = bytes[at++];
        let size = 0;
        for (let shift = 0, byte = 128; byte & 128; shift += 7) { byte = bytes[at++]; size += (byte & 127) * 2 ** shift; }
        at += size;
        if (id !== 0) kept.push(bytes.subarray(from, at));
    }
    return Buffer.concat(kept);
}
