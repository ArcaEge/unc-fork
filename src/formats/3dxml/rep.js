// A part's file in a 3DXML (.3DRep): its shape as triangles, for each face of
// the CAD model, at several finenesses.
//
//     Root > Rep (a bag of others) > Rep (PolygonalRepType)
//         PolygonalLOD: a coarser one, with Faces of its own
//         Faces > Face: `triangles`, `strips` and `fans` are numbers of vertices,
//             with commas between strips and between fans
//             SurfaceAttributes > Color: red, green and blue from 0 to 1
//         VertexBuffer > Positions, Normals: three numbers for each vertex

const TAG = /<(\/?)(?:\w+:)?(\w+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
const numbers = (text) => (text || '').split(/[\s,]+/).filter(Boolean).map(Number);
const lists = (text) => (text || '').split(',').map(numbers).filter((list) => list.length > 2);

export const attributeOf = (text, name) => new RegExp(`(?:^|\\s)(?:\\w+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(text)?.slice(1).find((value) => value !== undefined) ?? null;

// Calls `open(name, attributes, k)` and `close(name, k)` for each tag in turn,
// `k` being where it ends and where it starts.
export function eachTag(xml, open, close) {
    TAG.lastIndex = 0;
    for (let tag = TAG.exec(xml); tag; tag = TAG.exec(xml)) {
        const [all, ending, name, attributes, empty] = tag;
        // (What `open` calls may look for tags too.)
        const next = tag.index + all.length;
        if (!ending) open(name, attributes, next);
        if (ending || empty) close(name, tag.index);
        TAG.lastIndex = next;
    }
}

function trianglesOf(attributes, count) {
    const index = [];
    const add = (a, b, c) => { if (a < count && b < count && c < count && a !== b && b !== c && a !== c) index.push(a, b, c); };
    const plain = numbers(attributeOf(attributes, 'triangles'));
    for (let k = 0; k + 2 < plain.length; k += 3) add(plain[k], plain[k + 1], plain[k + 2]);
    // Every second triangle of a strip goes round the other way.
    for (const strip of lists(attributeOf(attributes, 'strips'))) for (let k = 0; k + 2 < strip.length; k++) add(strip[k], strip[k + 1 + (k % 2)], strip[k + 2 - (k % 2)]);
    for (const fan of lists(attributeOf(attributes, 'fans'))) for (let k = 1; k + 1 < fan.length; k++) add(fan[0], fan[k], fan[k + 1]);
    return index;
}

const colourOf = (attributes) => {
    const rgb = ['red', 'green', 'blue'].map((name) => Number(attributeOf(attributes, name) ?? NaN));
    return rgb.every((one) => one >= 0 && one <= 1) ? rgb : null;
};

// The meshes in such a file, as { name, position, normal, index, faces, colours },
// where `faces` are the first and last triangle of each.
export function meshesIn(xml) {
    const meshes = [];
    // The Reps it is inside of.
    const stack = [{ colour: null }];
    let face = null;
    let coarser = null;
    let from = 0;
    const close = (rep) => {
        const count = Math.floor((rep.position?.length || 0) / 3);
        // The coarser ones are only for want of the finest, and come best first.
        const kept = (rep.faces.length ? rep.faces : rep.coarser[0] || []);
        const mesh = { name: rep.name, position: rep.position, normal: rep.normal?.length === rep.position?.length ? rep.normal : null, index: [], faces: [], colours: [] };
        for (const { attributes, colour } of kept) {
            const index = trianglesOf(attributes, count);
            if (!index.length) continue;
            mesh.faces.push([mesh.index.length / 3, (mesh.index.length + index.length) / 3 - 1]);
            mesh.colours.push(colour || rep.colour);
            for (const one of index) mesh.index.push(one);
        }
        if (mesh.index.length) meshes.push(mesh);
    };
    eachTag(xml, (name, attributes, k) => {
        const rep = stack.at(-1);
        if (name === 'Rep' || name === 'Root' || name === 'AssociatedXML') stack.push({ tag: name, name: attributeOf(attributes, 'name'), colour: rep.colour, faces: [], coarser: [], position: null, normal: null });
        else if (name === 'PolygonalLOD') rep.coarser?.push(coarser = []);
        else if (name === 'Face') (coarser || rep.faces)?.push(face = { attributes, colour: null });
        else if (name === 'Color') {
            if (face) face.colour = colourOf(attributes);
            else if (!coarser) rep.colour = colourOf(attributes) || rep.colour;
        } else if (name === 'Positions' || name === 'Normals') from = k;
    }, (name, k) => {
        const rep = stack.at(-1);
        if (name === 'Face') face = null;
        else if (name === 'PolygonalLOD') coarser = null;
        else if (name === 'Positions') rep.position = numbers(xml.slice(from, k));
        else if (name === 'Normals') rep.normal = numbers(xml.slice(from, k));
        else if (stack.length > 1 && name === rep.tag) close(stack.pop());
    });
    return meshes;
}
