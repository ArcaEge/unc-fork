// The components of an assembly, from swXmlContents/COMPINSTANCETREE.

import { multiply } from '../../core/matrices.js';
import { attributes } from './sections.js';

// More than any real assembly has: a file can be made to refer to itself.
const MOST = 50000;
const DEEPEST = 50;

// A place as SolidWorks writes it: a 4×4 matrix by rows for row vectors, which
// is the same sixteen numbers as one by columns for column vectors. In metres.
function placeOf(text) {
    const m = (text || '').trim().split(/\s+/).map(Number);
    return m.length === 16 && m.every(Number.isFinite) ? m : null;
}

// The components in one list, each after the sub-assembly it is in, as
// { name, number, path, file, place, hidden, parent, assembly }:
//
// - `path` is its name and those of the sub-assemblies it is in, by which the
//   other sections know it (pathOf)
// - `file` is the name of the part's file and `place` its matrix in the whole
//   assembly, or null
// - `parent` is the number in the list of the sub-assembly it is in, or null,
//   and `assembly` whether it is one itself
//
// The XML has every model once, an assembly's with references to what is in
// it, placed in that assembly. So a sub-assembly that is used twice has its
// parts here twice. Each of the assembly's configurations has a model, and the
// one it was saved showing, which is the one there are meshes of, says so.
export function readComponents(tree) {
    const files = new Map([...tree.matchAll(/<swFile\b([^>]*)>/g)].map(([, text]) => attributes(text)).map((a) => [a.id, a.swPath || '']));
    const referencesIn = (text) => [...text.matchAll(/<swReference\b([^>]*)>/g)].map(([, found]) => attributes(found));
    const models = new Map();
    for (const [, text, inside] of tree.matchAll(/<swModel\b((?:"[^"]*"|[^">])*?)(?:\/>|>([\s\S]*?)<\/swModel>)/g)) {
        const model = attributes(text);
        models.set(model.id, { file: (files.get(model.swFileRef) || '').split(/[\\/]/).pop(), references: inside ? referencesIn(inside) : [] });
    }
    const configurations = [...tree.matchAll(/<swConfiguration\b([^>]*)>/g)].map(([, text]) => attributes(text));
    const shown = configurations.find((a) => a.swMostRecentConfiguration === 'YES') || configurations[0];
    const top = models.get(shown?.swModelRef)?.references;

    const components = [];
    const add = (references, parent, deep) => {
        for (const reference of references) {
            if (reference.swSuppressed === 'YES') continue;
            if (components.length >= MOST || deep > DEEPEST) throw new Error('it places more parts than this preview can draw');
            const model = models.get(reference.swModelRef);
            const own = placeOf(reference.swTransform);
            const inside = parent === null ? null : components[parent];
            const title = `${reference.swName}-${reference.swReferenceNumber}`;
            const assembly = Boolean(top?.length && model?.references.length);
            components.push({
                name: reference.swName,
                number: reference.swReferenceNumber,
                path: inside ? `${inside.path}/${title}` : title,
                file: model?.file || '',
                place: inside && own ? inside.place && multiply(inside.place, own) : own,
                hidden: reference.swHidden === 'YES',
                parent,
                assembly,
            });
            if (assembly) add(model.references, components.length - 1, deep + 1);
        }
    };
    // (Where none is said to be shown, everything there is.)
    add(top?.length ? top : referencesIn(tree), null, 0);
    return components;
}

// A component's path, from its name in the binary sections. There each one is
// followed by the assembly it is in: sub-1@whole/part-2@sub.
export const pathOf = (text) => text.split('/').map((one) => one.split('@')[0]).join('/');
