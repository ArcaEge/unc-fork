// Big STEP files, meshed in pieces: they come out as OpenCascade makes them of
// the whole.

import assert from 'node:assert/strict';
import test from 'node:test';
import { meshInPieces, inOrder } from '../src/formats/step/pieces.js';
import { readGraph, textOf, valuesOf, without } from '../src/formats/step/graph.js';
import { facesBeside, overlapping, shareOut } from '../src/formats/step/share.js';
import { pack, splitStep } from '../src/formats/step/split.js';
import { standIn, standsFor } from '../src/formats/step/stand-in.js';
import { createUnc } from '../src/index.js';
import { stepWriter } from './files.js';
import { mesher } from './occt.js';

const FINE = 0.002;
const text = (value) => new TextEncoder().encode(value);
const pieces = (bytes, workers = 3, more = {}) => meshInPieces(bytes, { ...mesher(), workers, ...more }, { deflectionOf: (size) => size * FINE });

// A file with the likes of what real ones have: a part of two solids in
// different colours, a pin with a coloured face used in several places, once
// more by an assembly in the assembly, and a copy of it written out again.
function assembly(padding) {
    const step = stepWriter();
    const block = step.box([40, 30, 10]);
    const [left, right] = [step.solid(block, "Left; #12=''s own"), step.solid(step.box([5, 6, 7], [50, 0, 0]), 'Right')];
    const two = step.product("''A'' (long; #3=X) B", [left, right]);
    const pin = step.prism([[0, 0], [4, 0], [5, 3], [2, 6], [-1, 3]], 20);
    const pinPart = step.product('Pin (long)', [step.solid(pin)]);
    const again = step.prism([[0, 0], [4, 0], [5, 3], [2, 6], [-1, 3]], 20);
    const copy = step.product('Pin copy', [step.solid(again)]);
    // An assembly with a shape of its own as well.
    const inner = step.product('Inner', [step.solid(step.box([2, 3, 4], [0, -9, 0]))]);
    const top = step.product('Top');
    step.use(top, two, [0, 0, 0]);
    step.use(top, pinPart, [10, 10, 10]);
    step.use(top, pinPart, [30, 12, 10], [0, 1, 0], [0, 0, 1]);
    step.use(top, inner, [-20, 0, 5], [1, 0, 0], [0, 1, 0]);
    step.use(inner, pinPart, [0, 0, 1], [0, 0, 1], [0, 1, 0]);
    step.use(inner, copy, [0, 9, 1]);
    step.colour(left, [1, 0, 0]);
    step.colour(right, [0, 0.5, 1]);
    step.colour(pin.faces[1], [0, 1, 0]);
    step.colour(again.faces[3], [1, 1, 0]);
    return step.done(padding);
}

const areaOf = ({ position, index }) => {
    let area = 0;
    for (let k = 0; k < index.length; k += 3) {
        const [a, b, c] = [0, 1, 2].map((n) => position.slice(index[k + n] * 3, index[k + n] * 3 + 3));
        const [u, v] = [b, c].map((p) => p.map((x, n) => x - a[n]));
        area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    }
    return area;
};

// The same meshes, in the same order, to within what placing them costs. A
// flat face with four corners may be cut along either diagonal.
function alike(made, whole) {
    assert.deepEqual(made.map((mesh) => mesh.name), whole.map((mesh) => mesh.name));
    assert.deepEqual(made.map((mesh) => mesh.color), whole.map((mesh) => mesh.color));
    assert.deepEqual(made.map((mesh) => mesh.faceColors), whole.map((mesh) => mesh.faceColors));
    assert.deepEqual(made.map((mesh) => mesh.faces), whole.map((mesh) => mesh.faces));
    assert.deepEqual(made.root, whole.root);
    made.forEach((mesh, k) => {
        assert.equal(mesh.index.length, whole[k].index.length);
        assert.ok(Math.abs(areaOf(mesh) / areaOf(whole[k]) - 1) < 1e-5);
        for (const name of ['position', 'normal']) {
            assert.equal(mesh[name].length, whole[k][name].length);
            assert.ok(mesh[name].every((x, n) => Math.abs(x - whole[k][name][n]) < 1e-4), `${name} of ${k}`);
        }
    });
}

test("a STEP file's records are found whatever is in their strings and comments", () => {
    const head = "ISO-10303-21;\nHEADER;\nFILE_NAME('a DATA; b','',(''),(''),'','','');\nENDSEC;\n";
    const graph = readGraph(text(`${head}DATA;\n#1=PRODUCT('it''s #12=X(;)','\n/* no */',#3 /* #9; */,(#7,\n #20));/* #5=GONE(); */\n#20 = ( LENGTH_UNIT() /* ; */ NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) ) ;\n#3=B("0#1;",$,1.5E-3,.T.);#7=C(#3,LENGTH_MEASURE(2.));\nENDSEC;\nEND-ISO-10303-21;\n`));
    assert.equal(graph.count, 4);
    assert.deepEqual([...graph.kinds].map((kind) => graph.names[kind]), ['PRODUCT', 'LENGTH_UNIT NAMED_UNIT SI_UNIT', 'B', 'C']);
    assert.deepEqual([...graph.refs], [2, 3, 1, 2]);
    assert.deepEqual([...graph.refsFrom], [0, 3, 3, 3, 4]);
    assert.deepEqual(valuesOf(textOf(graph, 0)), [{ text: "it's #12=X(;)" }, { text: '\n/* no */' }, { ref: 3 }, [{ ref: 7 }, { ref: 20 }]]);
    assert.deepEqual(valuesOf(textOf(graph, 1)).map((one) => one.kind), ['LENGTH_UNIT', 'NAMED_UNIT', 'SI_UNIT']);
    assert.deepEqual(valuesOf(textOf(graph, 3)), [{ ref: 3 }, { kind: 'LENGTH_MEASURE', values: [2] }]);
    // What isn't laid out so is left to OpenCascade.
    for (const wrong of ['', 'solid\n', head, `${head}DATA;\n#1=A(`, `${head}DATA;\n#1=A();\n#1=B();\nENDSEC;\n`, `${head}DATA;\nENDSEC;\nDATA;\nENDSEC;\n`]) assert.equal(readGraph(text(wrong)), null);
});

test('a record does without what is left out of a list, but not without a value of its own', () => {
    const graph = readGraph(text("HEADER;ENDSEC;DATA;#1=A();#2=A();#3=A();#4=L('x, #1',(#1,#2,#3),#3);#5=L('',(#1),#3);#6=(P((#1,#2))Q(#3));ENDSEC;"));
    const less = (k, ...gone) => without(graph, k, (place) => gone.includes(place));
    assert.equal(less(3, 0), "L('x, #1',(#2,#3),#3)");
    assert.equal(less(3, 1), "L('x, #1',(#1,#3),#3)");
    assert.equal(less(3, 0, 1), "L('x, #1',(#3),#3)");
    assert.equal(less(3, 2), null);
    assert.equal(less(4, 0), null);
    assert.equal(less(5, 0), '(P((#2))Q(#3))');
    assert.equal(less(5, 2), null);
});

test('a stand-in tells which shape it is for, and where it went', () => {
    let id = 0;
    const { records, face } = standIn(37, () => ++id, 900);
    assert.equal(face, 900);
    assert.ok(records.some((record) => record.startsWith('#900=ADVANCED_FACE')));
    // A quarter turn about z, twice as large, moved by 1, 2, 3.
    const to = ([x, y, z]) => [-2 * y + 1, 2 * x + 2, 2 * z + 3];
    const corners = [[200.37, 0, 0], [0, 100, 0], [0, 0, 0]];
    const { which, matrix } = standsFor(corners.flatMap(to), [0, 0, 1, 0, 0, 1, 0, 0, 1]);
    assert.equal(which, 37);
    [0, -2, 0, 1, 2, 0, 0, 2, 0, 0, 2, 3].forEach((x, k) => assert.ok(Math.abs(matrix[k] - x) < 1e-12));
    assert.equal(standsFor([0, 0, 0, 1, 0, 0, 0, 1, 0], null), null);
});

test('an assembly in pieces is as OpenCascade makes the whole', async () => {
    const bytes = assembly();
    const whole = await mesher().mesh(bytes, 'step');
    assert.equal(whole.length, 7);
    const made = await pieces(bytes);
    alike(made, whole);
    assert.deepEqual(made.missing, []);
    // The pin's other uses and its copy are meshed once each.
    assert.equal(splitStep(bytes).guess().length, 5);
});

test("a part's colours, of its solids and of single faces, are kept", async () => {
    const step = stepWriter();
    const [one, other] = [step.box([10, 20, 30]), step.box([5, 6, 7], [40, 0, 0])];
    const solids = [step.solid(one), step.solid(other), step.add(`SHELL_BASED_SURFACE_MODEL('',(${step.box([1, 2, 3], [60, 0, 0]).shell}))`)];
    step.product('Part', solids);
    step.colour(solids[0], [1, 0, 0]);
    step.colour(one.faces[2], [0, 0, 1]);
    step.colour(other.faces[4], [0, 1, 0]);
    const bytes = step.done();
    const whole = await mesher().mesh(bytes, 'step');
    assert.deepEqual(whole.map((mesh) => mesh.faceColors.filter(Boolean).length), [1, 1, 0]);
    assert.deepEqual(whole[0].color, [1, 0, 0]);
    alike(await pieces(bytes), whole);
});

test('colours come out as the file has them, of a whole body and of single faces', async () => {
    const step = stepWriter();
    const [plain, painted] = [step.box([10, 20, 30]), step.box([5, 6, 7], [40, 0, 0])];
    const solids = [step.solid(plain), step.solid(painted)];
    step.product('Part', solids);
    step.colour(solids[0], [0.9, 0.7, 0.2]);
    step.colour(solids[1], [0.5, 0.5, 0.5]);
    step.colour(painted.faces[2], [0.1, 0.02, 0.6]);
    const { components: [{ bodies }] } = await createUnc({ mesher }).open(step.done(), { name: 'made.step' });
    const near = (given, wanted) => [...given].forEach((value, k) => assert.ok(Math.abs(value - wanted[k]) < 1e-3, `${[...given]} is not ${wanted}`));
    near(bodies[0].color, [0.9, 0.7, 0.2]);
    near(bodies[1].colors.subarray(0, 3), [0.5, 0.5, 0.5]);
    near(bodies[1].colors.subarray(bodies[1].faceStarts[2] * 9).subarray(0, 3), [0.1, 0.02, 0.6]);
});

test('a big file goes in pieces by itself, says how far it is, and comes out the same', async () => {
    const [small, big] = [assembly(), assembly(1.6 * 2 ** 20)];
    const shares = [];
    let jobs = 0;
    const counting = () => { const one = mesher(); return { ...one, mesh: (...given) => { jobs++; return one.mesh(...given); } }; };
    const unc = createUnc({ mesher: counting });
    const opened = await unc.open(small, { name: 'made.step' });
    assert.equal(jobs, 1);
    const design = await unc.open(big, { name: 'made.step', onProgress: (event) => { if (event.stage === 'meshing') shares.push(event); } });
    assert.ok(jobs > 2);
    const told = ({ components, hiddenBodies, details, name }) => ({ name, details, hiddenBodies, components: components.map((one) => ({ name: one.name, hidden: one.hidden, bodies: one.bodies.map(({ name, color, colors, faceStarts, triangles }) => ({ name, color, colors: colors && [...colors], faceStarts, count: triangles.length })) })) });
    assert.deepEqual(told(design), told(opened));
    assert.equal(design.components.length, 5);
    assert.ok(shares.length > 5);
    shares.forEach(({ share, name, done, total }, k) => {
        assert.ok(share >= (shares[k - 1]?.share ?? 0) && share <= 1);
        assert.ok(name === 'made.step' && done <= total);
    });
});

test('some bodies come before the rest, and are the design\'s own', async () => {
    const unc = createUnc({ mesher });
    const early = [];
    const design = await unc.open(assembly(1.6 * 2 ** 20), { name: 'made.step', onBodies(bodies, { upAxis }) { early.push(...bodies); assert.match(upAxis, /^[yz]$/); } });
    const own = design.components.flatMap(({ bodies }) => bodies);
    assert.ok(early.length > 0);
    assert.equal(new Set(early).size, early.length);
    assert.ok(early.every((body) => own.includes(body)));
});

test('a big file opens again from what was kept, without OpenCascade', async () => {
    const kept = new Map();
    const store = {
        list: async () => [...kept.values()].map(({ entry }) => entry), get: async (key) => kept.get(key).model,
        put: async (entry, model) => { kept.set(entry.key, { entry, model: structuredClone(model) }); }, touch: async () => {}, remove: async () => {},
    };
    const open = (from) => createUnc({ mesher: from, remember: { store, slow: 0 } }).open(assembly(1.6 * 2 ** 20), { name: 'made.step' });
    const first = await open(mesher);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    const again = await open(() => assert.fail('OpenCascade is started'));
    assert.deepEqual(again.components, first.components);
    assert.deepEqual([again.hiddenBodies, again.details, again.upAxis], [first.hiddenBodies, first.details, first.upAxis]);
});

test('a solid of many faces is divided, and is whole again after', async () => {
    const step = stepWriter();
    const sides = 1300;
    const around = Array.from({ length: sides }, (_, k) => [100 * Math.cos((2 * Math.PI * k) / sides), 100 * Math.sin((2 * Math.PI * k) / sides)]);
    const drum = step.prism(around, 30);
    step.product('Drum', [step.solid(drum)]);
    step.colour(drum.faces[0], [1, 0, 0]);
    step.colour(drum.faces[700], [0, 0, 1]);
    const bytes = step.done();
    const plan = splitStep(bytes).plan([{ item: 0, deflection: 0.1 }], 3);
    assert.ok(plan.length > 2 && plan.every(({ units: [[item, part]] }) => item === 0 && part >= 0));
    alike(await pieces(bytes), await mesher().mesh(bytes, 'step'));
});

test('a piece that fails is tried by itself, and what never comes is named', async () => {
    const bytes = assembly(1.6 * 2 ** 20);
    const one = mesher();
    // The block's left solid, which is as wide as nothing else.
    const cursed = (file) => new TextDecoder().decode(file).includes('(40.,30.,10.)');
    let tries = 0;
    const failing = { ...one, workers: 2, mesh: async (file, kind, options) => {
        if (options?.deflection && cursed(file)) { tries++; throw new Error('out of memory'); }
        return one.mesh(file, kind, options);
    } };
    const design = await createUnc({ mesher: () => failing }).open(bytes, { name: 'made.step' });
    assert.equal(tries, 2);
    assert.equal(design.components.flatMap((component) => component.bodies).length, 6);
    assert.equal(design.hiddenBodies.length, 1);
    assert.equal(design.components[1].hidden.length, 1);
});

test('what stays in the outline is meshed as finely as the rest', async () => {
    const step = stepWriter();
    // Shells of this kind may share edges, so they aren't taken apart.
    const sheet = step.add(`SHELL_BASED_SURFACE_MODEL('',(${step.box([3, 4, 5]).shell}))`);
    const sheets = step.product('Sheets', [sheet], 'NON_MANIFOLD_SURFACE_SHAPE_REPRESENTATION');
    const block = step.product('Block', [step.solid(step.box([10, 20, 30])), step.solid(step.box([1, 2, 3], [0, 0, 40]))]);
    const top = step.product('Top');
    step.use(top, sheets, [50, 0, 0]);
    step.use(top, block, [0, 0, 0]);
    const bytes = step.done();
    alike(await pieces(bytes), await mesher().mesh(bytes, 'step'));
});

test('calling the opening off ends it', async () => {
    const control = new AbortController();
    let stopped = false;
    const one = mesher();
    const stopping = { ...one, stop() { stopped = true; }, mesh: async (file, kind, options) => {
        if (options?.deflection) control.abort();
        return one.mesh(file, kind, options);
    } };
    await assert.rejects(createUnc({ mesher: () => stopping }).open(assembly(1.6 * 2 ** 20), { name: 'made.step', signal: control.signal }), { name: 'AbortError' });
    assert.ok(stopped);
});

test('small shapes share a piece and large ones have their own', () => {
    const weights = [5, 90, 10, 200, 20, 30];
    const made = pack(weights.map((_, k) => k), (k) => weights[k], 100);
    assert.deepEqual(made.map(({ items }) => items), [[3], [1], [5, 4, 2, 0]]);
});

test("a solid's faces are shared out with those around them", () => {
    // A strip of faces, each sharing an edge with the next.
    const edges = Array.from({ length: 12 }, (_, k) => [k, k + 1]);
    const parts = shareOut(edges.map(() => 1), facesBeside(edges), 4);
    assert.deepEqual(parts.flatMap(({ own }) => own).sort((a, b) => a - b), edges.map((_, k) => k));
    assert.deepEqual(parts.map(({ own }) => own.length), [4, 4, 4]);
    assert.deepEqual(parts[1].around, [3, 8]);
    assert.deepEqual(shareOut([1, 1], facesBeside([[1], [2]]), 1), []);
});

test('several outlines go together in the order that each shows', () => {
    const order = [0, 1, 2, 3, 1, 4, 5, 6, 7, 8];
    const sets = overlapping(order, (item) => item, 3);
    assert.ok(sets.length > 1);
    for (let k = 1; k < order.length; k++) assert.ok(sets.some((set) => set.has(order[k - 1]) && set.has(order[k])));
    const mesh = (which) => ({ position: [200 + which / 100, 0, 0, 0, 100, 0, 0, 0, 0], normal: null, which });
    const outline = (list) => Object.assign(list.map(mesh), { root: { name: '', meshes: [], children: [{ name: 'Part', meshes: list.map((_, k) => k), children: [] }] } });
    const drawn = sets.map((set) => outline(order.filter((item) => set.has(item))));
    const lists = sets.map((set) => [...set]);
    const made = inOrder(drawn, order, lists);
    assert.deepEqual(made.map(({ which }) => which), order);
    assert.deepEqual(made.root.children[0].meshes, order.map((_, k) => k));
    assert.equal(inOrder(drawn, [...order].reverse(), lists), null);
});
