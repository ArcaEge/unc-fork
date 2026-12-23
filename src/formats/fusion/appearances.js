// Appearances and physical materials (the .protein assets in the file).

// Each appearance asset (a small zip in ProteinAssets.BlobParts) lists its
// records in AssetData/InstanceProperties.bin: a schema name, the appearance's
// id (u32 length, then ASCII), which library appearance it was made from and
// its schema's id (the same way), and then its fields. The current record of an
// appearance has a Prism schema and "_Post2015" after the id. Fusion can put
// that on again each time the design is converted, so there may be hundreds.
// A physical material's appearance is one whose library name has
// "_physmat_aspects:" in it.
const latin1 = new TextDecoder('latin1');
const RECORD = /(Prism\w*|Generic)Schema[\s\S]{4}([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})(?:_Post2015)*/g;
// Where a Prism record's colour is in its fields, after a zero and the u32 that
// says which kind it is: opaque, metal or layered. It is four doubles: red,
// green, blue (sRGB, 0 to 1) and an alpha, 1 or, in one from Autodesk's cloud
// library, 0. (What is transparent has its colour elsewhere.)
const COLOUR = new Map([[0, 8], [1, 8], [2, 21]]);

// Both files of an asset are kept in blocks of 128 bytes, each after the number
// of the block that goes on from it (or -1) and how many bytes of it are used
// (and a flag on the first of a record). This is the records on their own, as a
// block can end in the middle of a number or a name.
const BLOCK = 128;
export function unblocked(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = (bytes.length - 16) / (BLOCK + 8);
    if (count < 1 || !Number.isInteger(count) || view.getUint32(0, true) !== BLOCK + 8) return bytes;
    const out = new Uint8Array(count * BLOCK);
    const read = new Uint8Array(count);
    let length = 0;
    for (let first = 0; first < count; first++) {
        for (let block = first; block >= 0 && block < count && !read[block];) {
            read[block] = 1;
            const at = 16 + block * (BLOCK + 8);
            const used = view.getUint32(at + 4, true) & 0xffff;
            if (used > BLOCK) return bytes;
            out.set(bytes.subarray(at + 8, at + 8 + used), length);
            length += used;
            block = view.getInt32(at, true);
        }
    }
    return out.slice(0, length);
}

// Where a record's fields start, given where its id ends, or -1.
function fieldsAt(view, from) {
    let at = from;
    for (let k = 0; k < 2; k++) {
        const length = at + 4 <= view.byteLength ? view.getUint32(at, true) : 0;
        if (!length || length > 200) return -1;
        at += 4 + length;
    }
    return at + 8 <= view.byteLength ? at : -1;
}

function prismColour(view, from) {
    const fields = fieldsAt(view, from);
    const at = fields < 0 || view.getUint32(fields, true) ? NaN : fields + COLOUR.get(view.getUint32(fields + 4, true));
    if (!(at + 32 <= view.byteLength)) return null;
    const [r, g, b, alpha] = [0, 8, 16, 24].map((o) => view.getFloat64(at + o, true));
    return (alpha === 0 || alpha === 1) && [r, g, b].every((v) => v >= 0 && v <= 1) ? [r, g, b] : null;
}

// Some of Fusion's library appearances take their colour from a picture, such as
// a raw metal's or a leather's. The record then has white where the colour goes,
// and after it the id of a record with the picture's name. The picture itself is
// in Fusion's own library, not in the file, so these are what the ones known come
// to, as Fusion draws them. The rest stay white.
const PICTURES = new Map([['copper_raw_color.jpg', [0.69, 0.52, 0.48]]]);

// The name of the picture a record's colour is from, or null.
function pictureOf(view, text, from) {
    const fields = fieldsAt(view, from);
    const at = fields < 0 || view.getUint32(fields, true) ? NaN : fields + COLOUR.get(view.getUint32(fields + 4, true)) + 38;
    if (!(at + 40 <= view.byteLength) || view.getUint32(at, true) !== 36) return null;
    const id = text.slice(at + 4, at + 40);
    if (!/^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/.test(id)) return null;
    const bitmap = text.search(new RegExp(`UnifiedBitmapSchema[\\s\\S]{4}${id}`));
    return bitmap < 0 ? null : /[\w-]+\.(?:jpe?g|png|tiff?)/i.exec(text.slice(bitmap, bitmap + 2000))?.[0] ?? null;
}

// The first thing like a colour, for a record laid out in none of the ways
// known.
function colourAfter(view, from) {
    for (let k = from; k + 32 <= Math.min(view.byteLength, from + 800); k++) {
        if (view.getFloat64(k + 24, true) !== 1) continue;
        const rgb = [0, 8, 16].map((o) => view.getFloat64(k + o, true));
        if (rgb.every((v) => v === 0 || (v >= 1e-4 && v <= 1)) && rgb.some((v) => v > 0)) return rgb;
    }
    return null;
}

// A Generic record's colour, its alpha and how see-through it is, 0 to 1, from
// the fields at fixed places before and after its light filter, which is white
// with an alpha of 1: a cutout of 1, a flag and the colour before it, and the
// transparency after. Some files have four bytes fewer on either side. Null for one with a picture for any of them, which is laid out
// differently.
function genericAt(view, from) {
    const at = (k) => (k >= from && k + 8 <= view.byteLength ? view.getFloat64(k, true) : NaN);
    for (let k = from; k < from + 700; k++) {
        if (![0, 8, 16, 24].every((o) => at(k + o) === 1)) continue;
        for (const less of [0, 4]) {
            const [clear, alpha] = [at(k + 45 - less), at(k - 100 + less)];
            const rgb = [-124, -116, -108].map((o) => at(k + o + less));
            if (at(k - 133 + less) !== 1 || !(clear >= 0 && clear <= 1) || (alpha !== 0 && alpha !== 1) || !rgb.every((v) => v >= 0 && v <= 1)) continue;
            return { clear, rgb, alpha };
        }
    }
    return null;
}

export function readAppearances(file, into) {
    const properties = unblocked(file);
    const view = new DataView(properties.buffer, properties.byteOffset, properties.byteLength);
    const text = latin1.decode(properties);
    for (const match of text.matchAll(RECORD)) {
        const prism = match[1] !== 'Generic';
        const end = match.index + match[0].length;
        // Every appearance has a Generic record beside its current one. That is
        // the one to go by for what one can see through, and for what is from
        // the cloud library, whose current record may have two colours.
        const generic = prism ? null : genericAt(view, end);
        const sure = prism || Boolean(generic && (generic.clear || !generic.alpha));
        const known = into.colours.get(match[2]);
        if (known && (!sure || (prism && known.prism))) continue;
        const rgb = prism ? PICTURES.get(pictureOf(view, text, end)) || prismColour(view, end) || colourAfter(view, end) : generic?.rgb || colourAfter(view, end);
        if (rgb) into.colours.set(match[2], sure && generic ? { rgb, clear: generic.clear, prism: true } : { rgb, prism });
    }
    // Which library appearance each record is: the record's string after
    // its id ends in that appearance's own id ("…:Prism-256"), or is it
    // ("Generic"). The physical material names its appearance the same way.
    const after = (at) => {
        if (at + 4 > view.byteLength) return null;
        const length = view.getUint32(at, true);
        if (!length || length > 200 || at + 4 + length > view.byteLength) return null;
        const value = text.slice(at + 4, at + 4 + length);
        return /^[\w:.-]+$/.test(value) ? value : null;
    };
    for (const match of text.matchAll(RECORD)) {
        const from = after(match.index + match[0].length);
        if (from?.includes('_physmat_aspects:')) into.material ||= into.colours.get(match[2])?.rgb;
        const id = from?.split(':').pop();
        if (id && (match[1] !== 'Generic' || !into.looks.has(match[2]))) into.looks.set(match[2], id);
    }
    const look = text.match(/[\w-]+_physmat_aspects:([\w-]+)/);
    if (look && !into.materialLook) into.materialLook = look[1];
    // A physical material's record, and its density (kg/m\u00b3): the
    // first value Fusion's materials could have, in the structural record.
    for (const match of text.matchAll(/PhysMatSchema[\s\S]{4}([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})/g)) into.physical.add(match[1]);
    // Its class in Autodesk's material classification ("...Metal.Ferrous.
    // Carbon Steel"). The material's own name isn't kept, only its library
    // id (PrismMaterial-018 is Fusion's Steel).
    for (const match of text.matchAll(/Autodesk\.Material Classifications\.([\w .-]+)/g)) into.classes.add(match[1].trim());
    for (const match of text.matchAll(/Structural\w*Schema/g)) {
        for (let k = match.index + match[0].length; k + 8 <= Math.min(view.byteLength, match.index + 500); k++) {
            const value = view.getFloat64(k, true);
            if (value >= 100 && value <= 25000 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6) {
                into.densities.add(value);
                break;
            }
        }
    }
}

// Each library appearance's name, from the asset's
// AssetData/DefinitionIteratorProperties.bin: a schema name and a zero byte,
// the asset's id twice (u32 length, then ASCII), a count of categories and
// each one, then the name ("Steel - satin"). One from Autodesk's cloud library has
// its name and its schema's in place of the ids, and its id only in the name of
// its picture ("cloud/thumbnail/1/Prism-168.jpg").
export function readAssetNames(file, into) {
    const definitions = unblocked(file);
    const view = new DataView(definitions.buffer, definitions.byteOffset, definitions.byteLength);
    const text = latin1.decode(definitions);
    const ascii = (at) => {
        if (at + 4 > view.byteLength) return null;
        const length = view.getUint32(at, true);
        if (!length || length > 200 || at + 4 + length > view.byteLength) return null;
        const value = text.slice(at + 4, at + 4 + length);
        return /^[\x20-\x7e]+$/.test(value) ? { value, end: at + 4 + length } : null;
    };
    for (const match of text.matchAll(/(Prism\w*|Generic)Schema\0/g)) {
        const id = ascii(match.index + match[0].length);
        const again = id && ascii(id.end);
        if (again?.value === `${match[1]}Schema`) {
            const picture = text.slice(again.end, again.end + 400).match(/cloud\/thumbnail\/[\w/]*?([\w-]+)\.\w+/);
            if (picture && !into.lookNames.has(picture[1])) into.lookNames.set(picture[1], id.value);
            continue;
        }
        if (!again || again.value !== id.value) continue;
        const count = view.getUint32(again.end, true);
        if (count > 10) continue;
        let at = again.end + 4;
        for (let k = 0; k < count && at; k++) at = ascii(at)?.end;
        const name = at && ascii(at);
        if (name && !into.lookNames.has(id.value)) into.lookNames.set(id.value, name.value);
    }
}

// The bodies painted as their physical material is, having no appearance of
// their own, or a copy of the material's.
const unpainted = new WeakSet();
export const isUnpainted = (body) => unpainted.has(body);

// Gives each body a colour, or one per vertex when its faces differ. A face
// with no appearance has its body's, and a body with none has its physical
// material's.
export function paintBodies(components, appearances) {
    const colourOf = (id) => (id && appearances.colours.get(id)?.rgb) || null;
    const nameOf = (id) => (id && appearances.lookNames.get(appearances.looks.get(id))) || null;
    const { material, materialLook } = appearances;
    const own = (id) => colourOf(id) && !(material && materialLook && appearances.looks.get(id) === materialLook && colourOf(id).every((v, k) => v === material[k]));
    // Copies of a body painted the same way share their colours.
    const painted = new Map();
    for (const body of components.flatMap((component) => component.bodies)) {
        body.appearanceName = nameOf(body.appearance) || nameOf(body.material) || appearances.lookNames.get(appearances.materialLook) || null;
        const fallback = colourOf(body.appearance) || colourOf(body.material) || appearances.material;
        const perFace = body.faceAppearances.map((id) => colourOf(id) || fallback);
        const same = perFace.every((rgb) => rgb === perFace[0]);
        if (same) {
            body.color = perFace[0] || null;
        } else {
            // (Not a copy's own triangles, which would be made to be counted.)
            const { of } = body.copy || { of: body };
            const alike = perFace.map((rgb) => (rgb ? rgb.join() : '')).join(' ');
            if (!painted.has(of)) painted.set(of, new Map());
            const colors = painted.get(of).get(alike) || new Float32Array(of.triangles.length);
            if (!painted.get(of).has(alike)) {
                perFace.forEach((rgb, k) => {
                    const from = body.faceStarts[k] * 9;
                    const to = k + 1 < perFace.length ? body.faceStarts[k + 1] * 9 : colors.length;
                    for (let v = from; v < to; v += 3) colors.set(rgb || [0.63, 0.63, 0.63], v);
                });
                painted.get(of).set(alike, colors);
            }
            body.colors = colors;
        }
        // See-through only where every face is. Even clear glass shows a little.
        const clear = Math.min(...body.faceAppearances.map((id) => appearances.colours.get(colourOf(id) ? id : body.appearance)?.clear || 0));
        if (clear > 0 && clear <= 1) body.opacity = 1 - 0.7 * clear;
        if (!own(body.appearance) && !body.faceAppearances.some(own)) unpainted.add(body);
        delete body.faceAppearances;
        delete body.appearance;
        delete body.material;
    }
}
