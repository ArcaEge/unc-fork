// Small files made up for the tests, so no real design is kept in the repo.

import { deflateRawSync } from 'node:zlib';

const text = (string) => new TextEncoder().encode(string);
const joined = (parts) => {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length; }
    return out;
};

// A box's corners and its twelve triangles, facing out.
const CORNERS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
const TRIANGLES = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
const corners = ([x, y, z]) => CORNERS.map((c) => [c[0] * x, c[1] * y, c[2] * z]);

// An x by y by z box, in the file's own units (mm for most).
export function stlBox(size) {
    const c = corners(size);
    const bytes = new Uint8Array(84 + 50 * TRIANGLES.length);
    const view = new DataView(bytes.buffer);
    view.setUint32(80, TRIANGLES.length, true);
    TRIANGLES.forEach((t, k) => t.forEach((i, j) => c[i].forEach((v, a) => view.setFloat32(84 + 50 * k + 12 + 12 * j + 4 * a, v, true))));
    return bytes;
}
export const objBox = (size, library = '') => text([
    library && `mtllib ${library}`, 'o Box', ...corners(size).map((c) => `v ${c.join(' ')}`), library && 'usemtl paint',
    ...TRIANGLES.map((t) => `f ${t.map((i) => i + 1).join(' ')}`), ''].filter((line) => line !== '').join('\n'));
export const mtl = () => text('newmtl paint\nKd 1 0 0\n');
export const plyBox = (size) => text(`ply\nformat ascii 1.0\nelement vertex 8\nproperty float x\nproperty float y\nproperty float z\nelement face 12\nproperty list uchar int vertex_indices\nend_header\n${corners(size).map((c) => c.join(' ')).join('\n')}\n${TRIANGLES.map((t) => `3 ${t.join(' ')}`).join('\n')}\n`);
export const threemfBox = (size) => zipOf({
    '3D/3dmodel.model': text(`<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model" name="Box"><mesh><vertices>${corners(size).map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices><triangles>${TRIANGLES.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`),
});
export const dxfCircle = (radius) => text(['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', '0', 'CIRCLE', '8', 'Cut', '10', '0', '20', '0', '40', String(radius), '0', 'ENDSEC', '0', 'EOF', ''].join('\n'));
export const gcodeSquare = () => text('G21\nG90\nM82\nG1 Z0.2 F300\nG1 X0 Y0\nG1 X10 Y0 E1\nG1 X10 Y10 E2\nG1 X0 Y10 E3\nG1 X0 Y0 E4\n');

// A glTF binary of the box, in metres.
export function glbBox(size) {
    const positions = Float32Array.from(corners(size).flat());
    const index = Uint16Array.from(TRIANGLES.flat());
    const bin = joined([new Uint8Array(positions.buffer), new Uint8Array(index.buffer)]);
    const json = JSON.stringify({
        asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'Box' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [0, 0, 0], max: size }, { bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR' }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 96 }, { buffer: 0, byteOffset: 96, byteLength: 72 }], buffers: [{ byteLength: bin.length }],
    });
    const padded = text(json.padEnd(Math.ceil(json.length / 4) * 4));
    const chunk = (type, data) => joined([new Uint8Array(Uint32Array.of(data.length, type).buffer), data]);
    const body = joined([chunk(0x4e4f534a, padded), chunk(0x004e4942, bin)]);
    return joined([new Uint8Array(Uint32Array.of(0x46546c67, 2, 12 + body.length).buffer), body]);
}

// A STEP file of the box: its faces as planes between straight edges.
export function stepBox(size) {
    const lines = [];
    const add = (line) => { lines.push(`#${lines.length + 1}=${line};`); return `#${lines.length}`; };
    const real = (v) => (Number.isInteger(v) ? `${v}.` : String(v));
    const point = (p) => add(`CARTESIAN_POINT('',(${p.map(real).join(',')}))`);
    const way = (d) => add(`DIRECTION('',(${d.map(real).join(',')}))`);
    const c = corners(size);
    const vertices = c.map((p) => add(`VERTEX_POINT('',${point(p)})`));
    const edges = new Map();
    const edge = (a, b) => {
        const key = [Math.min(a, b), Math.max(a, b)].join();
        if (!edges.has(key)) {
            const [p, q] = key.split(',').map(Number);
            const d = c[q].map((v, k) => Math.sign(v - c[p][k]));
            edges.set(key, add(`EDGE_CURVE('',${vertices[p]},${vertices[q]},${add(`LINE('',${point(c[p])},${add(`VECTOR('',${way(d)},1.)`)})`)},.T.)`));
        }
        return add(`ORIENTED_EDGE('',*,*,${edges.get(key)},${a < b ? '.T.' : '.F.'})`);
    };
    const face = (loop, normal, across) => add(`ADVANCED_FACE('',(${add(`FACE_BOUND('',${add(`EDGE_LOOP('',(${loop.map((a, k) => edge(a, loop[(k + 1) % 4])).join(',')}))`)},.T.)`)}),${add(`PLANE('',${add(`AXIS2_PLACEMENT_3D('',${point(c[loop[0]])},${way(normal)},${way(across)})`)})`)},.T.)`);
    const faces = [face([0, 3, 2, 1], [0, 0, -1], [1, 0, 0]), face([4, 5, 6, 7], [0, 0, 1], [1, 0, 0]), face([0, 1, 5, 4], [0, -1, 0], [1, 0, 0]),
        face([1, 2, 6, 5], [1, 0, 0], [0, 1, 0]), face([2, 3, 7, 6], [0, 1, 0], [1, 0, 0]), face([3, 0, 4, 7], [-1, 0, 0], [0, 1, 0])];
    const solid = add(`MANIFOLD_SOLID_BREP('Box',${add(`CLOSED_SHELL('',(${faces.join(',')}))`)})`);
    const mm = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
    const rad = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
    const sr = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
    const near = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),${mm},'','')`);
    const context = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${near}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${mm},${rad},${sr}))REPRESENTATION_CONTEXT('',''))`);
    const shape = add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${context})`);
    const app = add("APPLICATION_CONTEXT('automotive design')");
    const product = add(`PRODUCT('Box','Box','',(${add(`PRODUCT_CONTEXT('',${app},'mechanical')`)}))`);
    const definition = add(`PRODUCT_DEFINITION('','',${add(`PRODUCT_DEFINITION_FORMATION('','',${product})`)},${add(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`)})`);
    add(`SHAPE_DEFINITION_REPRESENTATION(${add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)},${shape})`);
    return text(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('box.step','2020-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`);
}

// An archive with its files stored as they are.
export function zipOf(files) {
    const parts = [];
    const central = [];
    let at = 0;
    for (const [name, data] of Object.entries(files)) {
        const path = text(name);
        const head = new Uint8Array(30);
        const view = new DataView(head.buffer);
        view.setUint32(0, 0x04034b50, true);
        view.setUint32(18, data.length, true);
        view.setUint32(22, data.length, true);
        view.setUint16(26, path.length, true);
        const entry = new Uint8Array(46);
        const about = new DataView(entry.buffer);
        about.setUint32(0, 0x02014b50, true);
        about.setUint32(20, data.length, true);
        about.setUint32(24, data.length, true);
        about.setUint16(28, path.length, true);
        about.setUint32(42, at, true);
        parts.push(head, path, data);
        central.push(entry, path);
        at += head.length + path.length + data.length;
    }
    const list = joined(central);
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, Object.keys(files).length, true);
    view.setUint16(10, Object.keys(files).length, true);
    view.setUint32(12, list.length, true);
    view.setUint32(16, at, true);
    return joined([...parts, list, end]);
}

// ---------- STEP files with assemblies ----------

// A STEP file in the making: add(text) gives the new record's reference.
export function stepWriter() {
    const lines = [];
    const add = (record) => { lines.push(`#${lines.length + 1}=${record};`); return `#${lines.length}`; };
    // Always with a point, and with a capital E.
    const real = (x) => String(x).toUpperCase().replace(/^(-?\d+)(?![\d.])/, '$1.');
    const point = (p) => add(`CARTESIAN_POINT('',(${p.map(real).join(',')}))`);
    const way = (d) => add(`DIRECTION('',(${d.map(real).join(',')}))`);
    const place = (at = [0, 0, 0], z = [0, 0, 1], x = [1, 0, 0]) => add(`AXIS2_PLACEMENT_3D('',${point(at)},${way(z)},${way(x)})`);
    const length = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
    const angle = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
    const solidAngle = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
    const unsure = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-5),${length},'distance_accuracy_value','')`);
    const context = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${unsure}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${angle},${solidAngle}))REPRESENTATION_CONTEXT('',''))`);
    const program = add("APPLICATION_CONTEXT('automotive_design')");
    const productContext = add(`PRODUCT_CONTEXT('',${program},'mechanical')`);
    const designContext = add(`PRODUCT_DEFINITION_CONTEXT('part definition',${program},'design')`);

    // A prism: an outline of [x, y] corners, counterclockwise, from z 0 to
    // `height`, moved by `at`. Gives its shell and its faces: bottom, top and
    // one for each side.
    function prism(outline, height, at = [0, 0, 0], kind = 'CLOSED_SHELL') {
        const n = outline.length;
        const corners = [0, height].flatMap((z) => outline.map(([x, y]) => [x + at[0], y + at[1], z + at[2]]));
        const points = corners.map(point);
        const vertices = points.map((p) => add(`VERTEX_POINT('',${p})`));
        const minus = (a, b) => a.map((x, k) => x - b[k]);
        const unit = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
        const edges = new Map();
        const edge = (a, b) => {
            const [from, to] = [Math.min(a, b), Math.max(a, b)];
            const key = `${from} ${to}`;
            if (!edges.has(key)) edges.set(key, add(`EDGE_CURVE('',${vertices[from]},${vertices[to]},${add(`LINE('',${points[from]},${add(`VECTOR('',${way(unit(minus(corners[to], corners[from])))},1.)`)})`)},.T.)`));
            return add(`ORIENTED_EDGE('',*,*,${edges.get(key)},${a < b ? '.T.' : '.F.'})`);
        };
        const face = (loop, normal) => {
            const sides = loop.map((a, k) => edge(a, loop[(k + 1) % loop.length]));
            const bound = add(`FACE_OUTER_BOUND('',${add(`EDGE_LOOP('',(${sides.join(',')}))`)},.T.)`);
            const axes = add(`AXIS2_PLACEMENT_3D('',${points[loop[0]]},${way(normal)},${way(unit(minus(corners[loop[1]], corners[loop[0]])))})`);
            return add(`ADVANCED_FACE('',(${bound}),${add(`PLANE('',${axes})`)},.T.)`);
        };
        const around = outline.map((_, k) => k);
        const faces = [
            face([...around].reverse(), [0, 0, -1]),
            face(around.map((k) => k + n), [0, 0, 1]),
            ...around.map((k) => {
                const next = (k + 1) % n;
                const [dx, dy] = [outline[next][0] - outline[k][0], outline[next][1] - outline[k][1]];
                return face([k, next, next + n, k + n], unit([dy, -dx, 0]));
            }),
        ];
        return { shell: add(`${kind}('',(${faces.join(',')}))`), faces };
    }
    const box = ([x, y, z], at) => prism([[0, 0], [x, 0], [x, y], [0, y]], z, at);
    const solid = ({ shell }, name = '') => add(`MANIFOLD_SOLID_BREP('${name}',${shell})`);

    // A product showing these items, or none for an assembly.
    function product(name, items = [], kind = 'ADVANCED_BREP_SHAPE_REPRESENTATION') {
        const formation = add(`PRODUCT_DEFINITION_FORMATION('','',${add(`PRODUCT('${name}','${name}','',(${productContext}))`)})`);
        const definition = add(`PRODUCT_DEFINITION('design','',${formation},${designContext})`);
        const shown = add(`${items.length ? kind : 'SHAPE_REPRESENTATION'}('',(${[place(), ...items].join(',')}),${context})`);
        add(`SHAPE_DEFINITION_REPRESENTATION(${add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)},${shown})`);
        return { definition, shown };
    }
    // Puts `part` in `whole`, moved to `at` with its z and x axes turned.
    function use(whole, part, at, z, x) {
        const occurrence = add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('${lines.length}','','',${whole.definition},${part.definition},$)`);
        const move = add(`ITEM_DEFINED_TRANSFORMATION('','',${place()},${place(at, z, x)})`);
        const relation = add(`(REPRESENTATION_RELATIONSHIP('','',${part.shown},${whole.shown})REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${move})SHAPE_REPRESENTATION_RELATIONSHIP())`);
        add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${relation},${add(`PRODUCT_DEFINITION_SHAPE('','',${occurrence})`)})`);
    }
    function colour(item, [r, g, b]) {
        const area = add(`FILL_AREA_STYLE('',(${add(`FILL_AREA_STYLE_COLOUR('',${add(`COLOUR_RGB('',${real(r)},${real(g)},${real(b)})`)})`)}))`);
        const side = add(`SURFACE_SIDE_STYLE('',(${add(`SURFACE_STYLE_FILL_AREA(${area})`)}))`);
        const style = add(`PRESENTATION_STYLE_ASSIGNMENT((${add(`SURFACE_STYLE_USAGE(.BOTH.,${side})`)}))`);
        return add(`STYLED_ITEM('',(${style}),${item})`);
    }
    // The file's bytes, `padding` bytes larger than they need be.
    const done = (padding = 0) => text(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('made up','2020-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n/*${' '.repeat(padding)}*/\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`);
    return { add, place, prism, box, solid, product, use, colour, context, done };
}

// ---------- Parasolid ----------

// A box as a Parasolid file, in metres, as `form` has it: 'text', 'big' or
// 'little' (binary, by which end of a number comes first). `schema` is the text
// of the schema its nodes are laid out by (what schemaText gives) and `version`
// that schema's; without one the nodes say themselves how they differ from the
// base schema. `places`, if given, are where an assembly has the box: a turn
// (nine numbers, row by row), a move and what it is `called` there.
export function parasolidBox(size, { form = 'text', schema, version = null, colour = null, name = null, places = null, user = 0, ball = null } = {}) {
    const types = new Map(schema.split('\n').map((line) => {
        const [number, type, ...fields] = line.split(' ');
        return [type.replace('*', ''), { number: Number(number), variable: type.endsWith('*'), fields: fields.filter(Boolean).map((field) => /^(\w+):(\w)(?:\[(\d*)\])?$/.exec(field).slice(1)) }];
    }));
    const nodes = [];
    const node = (type, fields = {}) => nodes.push({ type, fields });

    // The first node is what the file is of.
    const assembly = places && node('ASSEMBLY');
    const body = node('BODY', { body_type: 1 });
    const region = node('REGION', { body, type: 'S' });
    const shell = node('SHELL', { region, body });
    const c = corners(size);
    const vertices = c.map((pvec) => node('VERTEX', { point: node('POINT', { pvec }) }));
    const edges = new Map();
    const sides = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
    const minus = (a, b) => a.map((v, k) => v - b[k]);
    const unit = (a) => a.map((v) => v / Math.hypot(...a));
    // Half a circle turned about its axis, with a loop of one vertex at each pole.
    const ballFace = (r) => {
        const profile = node('CIRCLE', { sense: '+', centre: [0, 0, 0], normal: [0, -1, 0], x_axis: [0, 0, -1], radius: r });
        const [start, end] = [[0, 0, -r], [0, 0, r]];
        const surface = node('SPUN_SURF', { sense: '+', profile, base: start, axis: [0, 0, 1], start, end, start_param: 0, end_param: Math.PI, x_axis: [1, 0, 0] });
        const face = node('FACE', { shell, surface, sense: '+' });
        const loops = [start, end].map((pvec) => {
            const loop = node('LOOP', { face });
            nodes[loop - 1].fields.halfedge = node('HALFEDGE', { loop, vertex: node('VERTEX', { point: node('POINT', { pvec }) }), sense: '+' });
            return loop;
        });
        nodes[loops[0] - 1].fields.next = loops[1];
        nodes[face - 1].fields.loop = loops[0];
        return face;
    };
    const faces = ball ? [ballFace(ball)] : sides.map((ring) => {
        const [a, b] = [minus(c[ring[1]], c[ring[0]]), minus(c[ring[3]], c[ring[0]])];
        const normal = unit([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);
        const surface = node('PLANE', { sense: '+', pvec: c[ring[0]], normal, x_axis: unit(a) });
        const face = node('FACE', { shell, surface, sense: '+' });
        const loop = node('LOOP', { face });
        nodes[face - 1].fields.loop = loop;
        const fins = ring.map((from, k) => {
            const to = ring[(k + 1) % 4];
            const both = [from, to].sort().join();
            const again = edges.get(both);
            const edge = again?.edge ?? node('EDGE', { curve: node('LINE', { sense: '+', pvec: c[from], direction: unit(minus(c[to], c[from])) }) });
            const fin = node('HALFEDGE', { loop, edge, vertex: vertices[to], sense: again ? '-' : '+' });
            if (again) {
                nodes[again.fin - 1].fields.other = fin;
                nodes[fin - 1].fields.other = again.fin;
            } else nodes[edge - 1].fields.halfedge = fin;
            edges.set(both, { edge, fin });
            return fin;
        });
        fins.forEach((fin, k) => { nodes[fin - 1].fields.forward = fins[(k + 1) % 4]; });
        nodes[loop - 1].fields.halfedge = fins[0];
        return face;
    });
    const attribute = (owner, title, values) => {
        const definition = node('ATTRIB_DEF', { identifier: node('ATT_DEF_ID', { string: title }) });
        node('ATTRIBUTE', { owner, definition, fields: [node(...values)] });
    };
    if (colour) attribute(faces[1], 'SDL/TYSA_COLOUR', ['REAL_VALUES', { values: colour }]);
    if (name) attribute(body, 'SDL/TYSA_NAME', ['CHAR_VALUES', { values: name }]);
    for (const { turn = [1, 0, 0, 0, 1, 0, 0, 0, 1], move, called } of places || []) {
        const instance = node('INSTANCE', { assembly, part: body, transform: node('TRANSFORM', { rotation_matrix: turn, translation_vector: move, scale: 1 }) });
        if (called) attribute(instance, 'SDL/TYSA_NAME', ['CHAR_VALUES', { values: called }]);
    }

    // What writes each kind of value.
    const out = [];
    const written = form === 'text';
    const number = (bytes, set) => (value) => {
        if (written) { out.push(text(value === null ? '?' : `${value} `)); return; }
        const view = new DataView(new ArrayBuffer(bytes));
        view[set](0, value ?? (set === 'setFloat64' ? -31415800000000 : 0), form === 'little');
        out.push(new Uint8Array(view.buffer));
    };
    const [small, short, whole, real] = [number(1, 'setUint8'), number(2, 'setInt16'), number(4, 'setInt32'), number(8, 'setFloat64')];
    const index = written ? short : (value) => (value < 32767 ? short(value + 1) : (short(-(value % 32767) - 1), short(Math.floor(value / 32767))));
    const string = (count, value) => { count(value.length); out.push(text(value)); };
    const one = (kind, value) => {
        if (kind === 'p') index(value || 0);
        else if (kind === 'c') out.push(text(value || '+'));
        else if (kind === 'l') out.push(written ? text(value ? 'T' : 'F') : Uint8Array.of(value ? 1 : 0));
        else if (kind === 'v' && !value) for (let k = 0; k < (written ? 1 : 3); k++) real(null);
        else if (kind === 'v') value.forEach(real);
        else ({ u: small, n: short, d: whole, f: real }[kind])(value ?? (kind === 'f' ? null : 0));
    };

    out.push(text({ text: 'T', big: 'PS', little: 'B' }[form]));
    string(whole, ': TRANSMIT FILE made up for a test');
    string(whole, version === null ? 'SCH_1300000_13006_13006' : `SCH_${version * 100}_${version}`);
    if (version === null) short(200);
    whole(user);
    const seen = new Set();
    nodes.forEach(({ type, fields: values }, k) => {
        const { number: kind, variable, fields } = types.get(type);
        const list = variable ? values[fields.at(-1)[0]] || [] : null;
        short(kind);
        if (version === null && !seen.has(type)) {
            if (type === 'REGION') {
                // As if a newer version had put a field in, and another last.
                small(fields.length + 2);
                out.push(text('CI'));
                string(small, 'brand_new');
                [short, index].forEach((write) => write(0));
                string(small, 'd');
                out.push(text(`${'C'.repeat(fields.length - 1)}A`));
                string(small, 'newer');
                short(1012);
                index(0);
                out.push(text('Z'));
            } else small(255);
        }
        seen.add(type);
        if (variable) whole(list.length);
        index(k + 1);
        fields.forEach(([field, kind, count], f) => {
            if (version === null && type === 'REGION' && f === 1) whole(42);
            const value = values[field];
            if (count === undefined) one(kind, value);
            else for (let j = 0; j < (count === '' ? list.length : Number(count)); j++) one(kind, value?.[j]);
        });
        if (version === null && type === 'REGION') index(0);
        for (let j = 0; j < user; j++) whole(7);
    });
    short(1);
    index(0);
    const transmit = joined(out);
    // Text is broken into lines of 80.
    const lines = written ? text(`${new TextDecoder().decode(transmit).replace(/.{80}/g, '$&\n')}\n`) : transmit;
    return joined([text(`**PART1;\nAPPL=A made-up program;\nDATE=2026-01-02;\nSITE=unknown;\n**PART2;\n**END_OF_HEADER${'*'.repeat(65)}\n`), lines]);
}

const numbersOf = (kind, values) => new Uint8Array(kind.from(values).buffer);

// A SolidWorks assembly's list of mates. Each has two sides, a component's name,
// where it is and, when it is turned, the rows of how: `turn`. Then what is mated,
// a point and a direction.
export function mateList(mates) {
    const side = ({ name, turn = null, offset }) => [marked(`${name}@Assem1`), new Uint8Array(8), new Uint8Array([turn ? 1 : 0]), numbersOf(Float64Array, [...(turn || []), ...offset, 1])];
    return joined(mates.flatMap(({ name, a, b, point, direction, radius = 0 }) => [
        marked(name), new Uint8Array(30), ...side(a), new Uint8Array(40), numbersOf(Float64Array, [...point, ...direction, radius]), new Uint8Array(40), ...side(b), new Uint8Array(60),
    ]));
}

// A string as SolidWorks marks one.
export const marked = (name) => joined([new Uint8Array([0xff, 0xfe, 0xff, name.length]), numbersOf(Uint16Array, [...name].map((c) => c.charCodeAt(0)))]);
const i32 = (...values) => numbersOf(Int32Array, values);
const u16 = (...values) => numbersOf(Uint16Array, values);
const f32 = (...values) => numbersOf(Float32Array, values);
const f64 = (...values) => numbersOf(Float64Array, values);

// A SolidWorks part's Contents/Config-0-ResolvedFeatures, with only what is
// read of it. Each of `features` has an `id` and a `name`; a sketch has `points`
// ([x, y] in metres), `curves` and a `plane` ({ turn, offset, face }). A curve
// has the numbers of its ends, `a` and `b`, the bytes that say its `kind`, and
// maybe `flags`. One with an `outside` was projected in. `old` leaves out
// what SolidWorks 2018 added.
export function resolvedFeatures(features, { old = false } = {}) {
    const record = (body, { flags = 4, profile = 0, outside = null } = {}) => joined([
        new Uint8Array([0xff, 0xff, 0x1f, 0, 3]), i32(-1), u16(0xffff, 0xffff), f32(-1), i32(0), u16(0, 4, 2, 1, profile), f32(-1),
        outside || u16(0), u16(flags), new Uint8Array(9), f64(1), new Uint8Array(old ? 0 : 8), body,
    ]);
    const frame = ({ turn = null, offset = [0, 0, 0] }) => [new Uint8Array([turn ? 1 : 0]), f64(...(turn || []), ...offset, 1)];
    return joined(features.flatMap(({ id, name, points, curves = [], plane = {} }) => [
        new Uint8Array(20), marked(name), new Uint8Array(8), i32(id), new Uint8Array(40),
        ...(points ? [
            i32(points.length), new Uint8Array(10),
            ...points.flatMap((point) => [record(joined([u16(0x1e), f64(...point), new Uint8Array(40)])), new Uint8Array(10)]),
            ...curves.flatMap(({ a, b, kind, flags, outside, body }) => [
                record(body || joined([u16(a, b), i32(1), f64(-1), kind]), { flags, outside, profile: 1 }), new Uint8Array(10),
            ]),
            new Uint8Array(200), ...frame(plane), ...(plane.face ? [new Uint8Array([0, 1, 0]), ...frame(plane.face), new Uint8Array(1)] : [new Uint8Array(3)]),
            i32(2, -1), new Uint8Array(30),
        ] : []),
    ]));
}
// What says a curve's kind.
export const sketchCurve = {
    line: () => new Uint8Array(12),
    arc: (centre, sense = 1) => joined([i32(sense), u16(centre), i32(-2, -2, -2, -2)]),
    ellipse: (centre, ends, sense = 1) => joined([i32(sense), u16(centre, ...ends), new Uint8Array(16)]),
    parabola: (focus, vertex) => joined([i32(focus, vertex, -2, -2)]),
    // `through` are the numbers of its points.
    spline: (degree, through, knots, poles) => joined([
        i32(2), u16(degree + 1, 0x8123, through.length), ...through.map((k) => joined([u16(0x8456, k), i32(-1, 0)])), new Uint8Array(86),
        i32(knots.length), f64(...knots), i32(poles.length), f64(...poles.flat()), i32(0),
    ]),
    // The record of a slot, which only refers to the curves round it.
    slot: () => joined([new Uint8Array(8), ...[0, 1, 2, 3, 4, 5].map((k) => joined([u16(0x80bc, k), i32(-1, 0)]))]),
};

// A SolidWorks file of these sections, each { name: bytes or text }.
export function solidworksFile(sections) {
    return joined([new Uint8Array([1, 2, 3, 4, 0, 0, 0, 4]), ...Object.entries(sections).map(([name, data]) => {
        const bytes = typeof data === 'string' ? text(data) : data;
        const packed = deflateRawSync(bytes);
        return joined([new Uint8Array([0x14, 0, 6, 0, 8, 0]), i32(0, 0, packed.length, bytes.length, name.length), text(name).map((c) => (c << 4) | (c >> 4)), packed]);
    })]);
}
// Faces as SolidWorks draws them, each a strip of triangles, in metres.
export const displayLists = (strips) => joined(strips.flatMap((points) => [
    i32(4, 8, 2, 1, points.length), i32(12, 100, 2, points.length), f32(...points.flat()), i32(12, 100, 2, points.length), f32(...points.flatMap(() => [0, 0, 1])),
]));
// The sections of a SolidWorks assembly that hold its components' meshes. Each
// component has a `name` and its `faces`, or is `like` an earlier one, whose
// mesh it has. One with neither has a mesh that isn't anywhere.
export function tessellations(components) {
    const idOf = (k) => numbersOf(Uint32Array, [0x51a3c0d7 + k, 0x2b00771 * (k + 1)]);
    const directory = components.flatMap(({ name, faces, like }, k) => [
        marked(name), i32(100, 0, 0), ...(faces
            ? [new Uint8Array(8), idOf(k), marked('000-000-001'), i32(0)]
            : [idOf(like ?? 1000), idOf(k), marked(''), i32(-1)]),
        i32(1, 104, 80, 6, k + 2),
    ]);
    return {
        'FaceTessellations/Directory': joined([i32(2, 80, components.length, 1), ...directory]),
        'FaceTessellations/000-000-001': joined(components.flatMap(({ faces }, k) => (faces ? [idOf(k), new Uint8Array(12), displayLists(faces)] : []))),
    };
}
