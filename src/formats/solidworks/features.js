// The feature list and its dimensions.

import { unescape } from '../../core/names.js';
import { attributes as attributesOf } from './sections.js';

// What the feature tree holds that isn't modelling: folders, planes, lights.
const NOT_FEATURES = new Set([
    'Annotations', 'Surface Bodies', 'Solid Bodies', 'SOLIDWORKS Materials', 'Ambient', 'Directional', 'Spot', 'Point',
    'Equations', 'Notes', 'Exploded Views', 'Markups', 'Sensors', 'Favorites', 'History', 'Selection Sets',
    'Lights and Cameras', 'Design Binder', 'Comments', 'Origin', 'Plane', 'PLANE', 'Live Section Planes', 'Mates',
    'ConfigurationManager',
]);

const KINDS = [
    [/extrude|extrusion/i, 'extrude'], [/revolve/i, 'revolve'], [/fillet/i, 'fillet'], [/chamfer/i, 'chamfer'],
    [/hole/i, 'hole'], [/shell/i, 'shell'], [/mirror/i, 'mirror'], [/pattern/i, 'pattern'], [/combine/i, 'combine'],
    [/split/i, 'split'], [/move|copy/i, 'move'],
];

// A dimension as SolidWorks shows it; <MOD-DIAM> is its diameter sign.
// Other markup in the value is dropped by removing every angle bracket that
// is left, so nothing tag-like survives however it was nested. The viewer
// sets the result as text, never as HTML.
const dimension = (text) => unescape(text).replace(/<MOD-DIAM>/g, '⌀').replace(/[<>]/g, '').trim();

// The file gives each dimension a name (D1, D2…) and its value, so what it
// measures is told from how SolidWorks writes the value.
const roleOf = (value) => (/^R/.test(value) ? 'Radius' : /^⌀/.test(value) ? 'Diameter' : /°$/.test(value) ? 'Angle' : 'Dimension');

// Everything in the tree with a name, planes and folders too. (Ids start at 1,
// and configurations are given 0.)
export function readNames(xml) {
    return [...xml.matchAll(/<\w+\b([^>]*)>/g)].map(([, text]) => attributesOf(text))
        .filter((attributes) => Number(attributes.id) && attributes.Name).map((attributes) => ({ id: Number(attributes.id), name: attributes.Name }));
}

export function readFeatures(xml) {
    const start = xml.indexOf('<Keywords');
    if (start < 0) return [];
    const body = xml.slice(start);
    const steps = [];
    const pattern = /<(Sketch|Extrusion|Feature)\b([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/g;
    for (const match of body.matchAll(pattern)) {
        const attributes = attributesOf(match[2]);
        const id = Number(attributes.id);
        const type = attributes.Type || (match[1] === 'Sketch' ? 'Sketch' : match[1]);
        if (!attributes.Name || !Number.isFinite(id) || NOT_FEATURES.has(type) || NOT_FEATURES.has(attributes.Name)) continue;
        const sketch = match[1] === 'Sketch';
        const parameters = [...(match[4] || '').matchAll(/<Dimension Name="([^"]*)">([\s\S]*?)<\/Dimension>/g)]
            .map(([, name, value]) => ({ name: unescape(name), role: roleOf(dimension(value)), expression: dimension(value) }))
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        const kind = sketch ? 'sketch' : (KINDS.find(([test]) => test.test(type) || test.test(attributes.Name)) || [null, 'other'])[1];
        const title = sketch ? 'Sketch' : type === 'Extrusion' ? 'Extrude' : type.replace(/([a-z])([A-Z])/g, '$1 $2');
        steps.push({ id, name: attributes.Name, title, kind, sketch, profile: null, settings: [], parameters });
    }
    // The tree's order is the order the features were made in, which is
    // the order of their ids.
    return steps.sort((a, b) => a.id - b.id);
}
