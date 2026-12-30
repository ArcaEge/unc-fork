// The licences of cadmpeg and of every crate built into its modules, as one
// text, which goes beside them.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const filesIn = (folder) => (existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : [])
    .filter((one) => one.isFile() && /^(licen[cs]e|copying|unlicense|notice)/i.test(one.name) && !/docs/i.test(one.name)).map(({ name }) => join(folder, name)).sort();

// `made`: what is built, each a folder, a target and features.
export function licences(made) {
    const linked = new Map();
    for (const one of made) for (const [id, crate] of linkedIn(one)) linked.set(id, crate);

    // By text, since many share one.
    const texts = new Map();
    for (const { name, version, license, manifest_path: manifest } of linked.values()) {
        const own = dirname(manifest);
        // (cadmpeg's crates have theirs at the top of its repository.)
        const files = [own, join(own, '../..')].map(filesIn).find((list) => list.length) || [];
        const text = files.map((file) => readFileSync(file, 'utf8').trim()).join('\n\n') || `${license} (the crate has no text of it)`;
        if (!texts.has(text)) texts.set(text, []);
        texts.get(text).push(`${name} ${version} (${license})`);
    }
    return `These modules are made of cadmpeg (https://github.com/cadmpeg/cadmpeg) and these crates.\n\n${[...texts].map(([text, names]) => `${'='.repeat(80)}\n${names.sort().join('\n')}\n${'-'.repeat(80)}\n${text}\n`).join('\n')}`;
}

// The crates that end up in a module, by their ids.
function linkedIn({ folder, target, features }) {
    const told = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', target, '--features', features.join(',')], { cwd: folder, maxBuffer: 1 << 28 }));
    const packages = new Map(told.packages.map((one) => [one.id, one]));
    const nodes = new Map(told.resolve.nodes.map((one) => [one.id, one]));
    // What is linked in: not what only builds or tests it.
    const linked = new Map();
    const add = (id) => {
        if (linked.has(id)) return;
        linked.set(id, packages.get(id));
        for (const { pkg, dep_kinds: kinds } of nodes.get(id).deps) {
            const macro = packages.get(pkg).targets.some(({ kind }) => kind.includes('proc-macro'));
            if (!macro && kinds.some(({ kind }) => kind === null)) add(pkg);
        }
    };
    add(told.resolve.root);
    linked.delete(told.resolve.root);
    return linked;
}
