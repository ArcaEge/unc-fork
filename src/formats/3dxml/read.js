// A 3DXML's parts, where its assembly has them.
//
//     Reference3D: a part or an assembly
//     Instance3D: one of those, IsInstanceOf, in another, IsAggregatedBy, where
//         RelativeMatrix puts it: its three axes and its origin
//     ReferenceRep: a shape, in the `associatedFile`
//     InstanceRep: a shape in a part, named as an Instance3D names them

import { design } from '../../core/bodies.js';
import { multiply } from '../../core/matrices.js';
import { unescape } from '../../core/names.js';
import { bodyAt, STILL } from '../../core/placing.js';
import { listZip, unzipEntry } from '../../core/zip.js';
import { bodyFrom } from '../../kernels/shared.js';
import { attributeOf, eachTag, meshesIn } from './rep.js';

const TO_CM = [0.1, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, 0.1, 0];
// What a file can place in all, and how deep, as for any assembly.
const MOST = 100_000;
const DEEPEST = 100;
// A page can't hold much more than this as text.
const LONGEST = 256 * 2 ** 20;
const GREY = [0.63, 0.63, 0.63];

const text = (bytes) => new TextDecoder().decode(bytes);
// What a file of the same design is called: urn:3DXML:Arm.3DRep.
const fileOf = (urn) => {
    const name = unescape(urn || '').replace(/^urn:3DXML:/i, '').replace(/#.*$/, '');
    try { return decodeURIComponent(name); } catch { return name; }
};

export async function read3dxml(bytes, { progress, signal, sibling }) {
    progress({ stage: 'reading' });
    const files = filesOf(bytes, sibling);
    const main = await files.main();
    const { parts, shapes, root } = await structureOf(main, files);

    const missing = new Set();
    let unread = 0;
    const drawn = new Map();
    // A shape's bodies, each as bodyAt takes it.
    const bodiesOf = (shape) => {
        if (!drawn.has(shape)) {
            drawn.set(shape, (async () => {
                // (The others are in a form of CATIA's own.)
                if (shape.format && shape.format !== 'TESSELLATED') { unread++; return []; }
                const found = shape.file ? await files.read(shape.file) : null;
                if (shape.file && !found) { missing.add(shape.file); return []; }
                signal?.throwIfAborted();
                progress({ stage: 'meshing', name: shape.name || '', done: drawn.size - 1, total: shapes.size });
                return meshesIn(found ?? shape.xml).map(bodyOf);
            })());
        }
        return drawn.get(shape);
    };

    const components = [{ name: null, bodies: [], sketches: [], hidden: [] }];
    const used = new Map();
    const fill = async (part, matrix, component, deep) => {
        if (deep > DEEPEST) throw new Error('it places more parts than this preview can draw');
        for (const id of part.shapes) {
            const shape = shapes.get(id);
            if (!shape) continue;
            const some = await bodiesOf(shape);
            for (const one of some) {
                const body = bodyAt(one, matrix, used, async () => null);
                body.name = one.name || part.name || `Body${components[0].bodies.length + 1}`;
                component.bodies.push(body);
            }
        }
        for (const child of part.children) {
            const of = parts.get(child.of);
            if (!of) continue;
            if (components.length >= MOST) throw new Error('it places more parts than this preview can draw');
            const made = { name: child.name || of.name || `Part${components.length}`, bodies: [], sketches: [], hidden: [], parent: components.indexOf(component) };
            components.push(made);
            await fill(of, child.matrix ? multiply(matrix, child.matrix) : matrix, made, deep + 1);
        }
    };
    if (root) await fill(root, STILL, components[0], 0);
    // An older file has its shapes with nothing that places them.
    else for (const shape of shapes.values()) for (const one of await bodiesOf(shape)) components[0].bodies.push(Object.assign(bodyAt(one, STILL, used, async () => null), { name: one.name || shape.name || 'Body' }));

    if (!components.some(({ bodies }) => bodies.length)) {
        if (missing.size) throw new Error(`its parts are in other files, which aren't here: ${[...missing].slice(0, 3).join(', ')}`);
        if (unread) throw new Error("its shapes are saved in a form of CATIA's own that can't be read yet. One exported as tessellated can");
        throw new Error('it holds no shapes this preview can draw');
    }
    return { ...design([]), components, references: [...missing], details: unread ? [['Not drawn', `${unread} ${unread === 1 ? 'shape' : 'shapes'}`]] : [], upAxis: 'z' };
}

// The files that a design is made of: in the zip, or beside it.
function filesOf(bytes, sibling) {
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
        return { main: async () => text(bytes), read: async (name) => { const found = await sibling(name); return found && text(new Uint8Array(found)); } };
    }
    const entries = new Map([...listZip(bytes)].map(([name, entry]) => [name.toLowerCase(), entry]));
    const read = async (name) => {
        const entry = entries.get(name.toLowerCase());
        if (entry?.size > LONGEST) throw new Error('a part of it is too large to preview here');
        return entry ? text(await unzipEntry(entry)) : null;
    };
    return {
        read,
        async main() {
            const root = /<Root>\s*([^<]+?)\s*<\/Root>/.exec(await read('Manifest.xml') || '')?.[1];
            const found = (root && await read(unescape(root))) || await read([...entries.keys()].find((name) => name.endsWith('.3dxml')) || '');
            if (!found) throw new Error('it has no design in it');
            return found;
        },
    };
}

// Its parts and shapes by number, those of another file of the design with that
// file's name before it.
async function structureOf(main, files) {
    const parts = new Map();
    const shapes = new Map();
    const waiting = [['', main]];
    const asked = new Set(['']);
    let root = null;
    while (waiting.length) {
        const [own, xml] = waiting.shift();
        const idIn = (reference) => {
            const [, file, id] = /^(?:urn:3DXML:)?(.*?)[#:]?(\d+)$/i.exec(reference.trim()) || [];
            const named = /\.3dxml$/i.test(file || '') ? fileOf(file) : own;
            return { file: named, key: `${named}#${id}` };
        };
        const part = (key) => { if (!parts.has(key)) parts.set(key, { name: null, children: [], shapes: [] }); return parts.get(key); };
        const needed = new Set();
        let one = null;
        let from = 0;
        eachTag(xml, (name, attributes, k) => {
            if (name === 'ProductStructure' && !own) root = attributeOf(attributes, 'root');
            if (name === 'Reference3D') part(`${own}#${attributeOf(attributes, 'id')}`).name = unescape(attributeOf(attributes, 'name') || '');
            else if (/^(Instance3D|InstanceRep|ReferenceRep|Representation)$/.test(name)) one = { name: unescape(attributeOf(attributes, 'name') || ''), id: attributeOf(attributes, 'id'), format: attributeOf(attributes, 'format'), file: fileOf(attributeOf(attributes, 'associatedFile')) };
            else if (name === 'IsAggregatedBy' || name === 'IsInstanceOf' || name === 'RelativeMatrix' || name === 'AssociatedXML') from = name === 'AssociatedXML' ? k - 1 : k;
        }, (name, k) => {
            if (!one) return;
            if (name === 'IsAggregatedBy' || name === 'IsInstanceOf') {
                const { file, key } = idIn(xml.slice(from, k));
                if (file !== own && !asked.has(file)) needed.add(file);
                one[name] = key;
            } else if (name === 'RelativeMatrix') {
                const m = xml.slice(from, k).trim().split(/\s+/).map(Number);
                if (m.length === 12 && m.every(Number.isFinite)) one.matrix = [m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, m[9] / 10, m[10] / 10, m[11] / 10, 1];
            } else if (name === 'AssociatedXML') one.xml = `<Root>${xml.slice(from + 1, k)}</Root>`;
            else if (name === 'Instance3D') { part(one.IsAggregatedBy).children.push({ name: one.name, of: one.IsInstanceOf, matrix: one.matrix }); one = null; }
            else if (name === 'InstanceRep') { part(one.IsAggregatedBy).shapes.push(one.IsInstanceOf); one = null; }
            else if (name === 'ReferenceRep' || name === 'Representation') { shapes.set(`${own}#${one.id}`, one); one = null; }
        });
        for (const file of needed) {
            asked.add(file);
            const found = await files.read(file);
            if (found) waiting.push([file, found]);
        }
    }
    const placed = new Set([...parts.values()].flatMap(({ children }) => children.map(({ of }) => of)));
    return { parts, shapes, root: parts.get(`#${root}`) || [...parts].find(([key]) => !placed.has(key))?.[1] || null };
}

function bodyOf({ name, colours, ...mesh }) {
    const body = { ...bodyFrom([mesh], TO_CM), faceSurfaces: [] };
    if (new Set(colours.map(String)).size > 1) {
        body.colors = new Float32Array(body.triangles.length);
        colours.forEach((colour, f) => {
            const end = f + 1 < body.faceStarts.length ? body.faceStarts[f + 1] * 9 : body.colors.length;
            for (let v = body.faceStarts[f] * 9; v < end; v += 3) body.colors.set(colour || GREY, v);
        });
    } else if (colours[0]) [body.color] = colours;
    return { name: unescape(name || ''), body };
}
