// Checks the rules that keep unc's parts apart, which nothing else would
// notice being broken:
//
// - a format imports nothing from another format, and nothing outside
//   formats/ but index.js imports a format
// - workers reach only relative imports (a page's import map doesn't apply
//   inside a worker)
// - the package, the Rust and the built module are all there and agree

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODULES } from '../src/kernels/cadmpeg-modules.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const src = join(root, 'src');
const files = readdirSync(src, { recursive: true }).filter((name) => name.endsWith('.js')).map((name) => join(src, name));
const problems = [];

const importsOf = (file) => [...readFileSync(file, 'utf8').matchAll(/^\s*(?:import|export)\b[^'"\n]*?(?:from\s*)?['"]([^'"]+)['"]|\bimport\(['"]([^'"]+)['"]\)/gm)].map((m) => m[1] || m[2]);
const formatOf = (file) => relative(join(src, 'formats'), file).match(/^([^.][^/\\]*)[/\\]/)?.[1] ?? null;
const show = (file) => relative(root, file);

const graph = new Map();
for (const file of files) {
    const reached = [];
    for (const name of importsOf(file)) {
        if (!name.startsWith('.')) { reached.push(name); continue; }
        const target = resolve(dirname(file), name);
        reached.push(target);
        if (!existsSync(target)) problems.push(`${show(file)} imports ${name}, which isn't there`);
        const [own, other] = [formatOf(file), formatOf(target)];
        if (other && own !== other && show(file) !== join('src', 'index.js')) {
            problems.push(`${show(file)} imports from the ${other} format: use ctx.read('${other}', ...) or move what they share to core/`);
        }
    }
    graph.set(file, reached);
}

for (const worker of files.filter((file) => file.endsWith('worker.js'))) {
    const seen = new Set();
    const visit = (file) => {
        if (seen.has(file)) return;
        seen.add(file);
        for (const next of graph.get(file) || []) {
            if (graph.has(next)) visit(next);
            else if (!next.startsWith('/') && !/^[A-Z]:/.test(next)) problems.push(`${show(worker)} reaches '${next}' through ${show(file)}: a worker can only use relative imports`);
        }
    };
    visit(worker);
}

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const crate = readFileSync(join(root, 'Cargo.toml'), 'utf8').match(/^version = "([^"]+)"/m)?.[1];
const own = readFileSync(join(src, 'version.js'), 'utf8').match(/VERSION = '([^']+)'/)?.[1];
if (version !== own) problems.push(`package.json is version ${version} but src/version.js is ${own}`);
if (version !== crate) problems.push(`package.json is version ${version} but Cargo.toml is ${crate}`);
for (const name of ['unc.wasm', ...Object.keys(MODULES).map((one) => `cadmpeg/${one}.wasm.gz`)]) if (!existsSync(join(src, 'kernels', name))) problems.push(`src/kernels/${name} isn't built: run npm run build`);

if (problems.length) {
    console.error(problems.map((problem) => `- ${problem}`).join('\n'));
    process.exit(1);
}
console.log(`${files.length} files checked`);
