// A body's exact shape, from the numbers sabShape and parasolidShape give, as
// solids.js takes one:
//
//   vertices  their places
//   edges     { a, b, curve, from, to }: which vertices it goes between, along
//             which run of the curve
//   shells    { lump, faces }, each face { reversed, surface, loops }, whose
//             loops are of { edge, backwards }
//
// Surfaces are also made of a curve or of another surface: { kind: 'swept',
// curve, along }, { kind: 'spun', curve, point, axis } and { kind: 'offset',
// under, distance }. Such a curve is the whole of it, a line then as its `point`
// and `direction`.
//
// A curve or surface that can't be told is null. `loose`, if there, is how far
// edges can be from the faces beside them.

export function kernelShape(numbers, matrix = null) {
    let at = 0;
    const take = (n) => numbers.subarray(at, (at += n));
    const next = () => numbers[at++];
    const many = (make) => Array.from({ length: next() }, make);
    const move = next() ? take(13) : null;
    const own = move
        ? (p) => [0, 1, 2].map((j) => (p[0] * move[j] + p[1] * move[3 + j] + p[2] * move[6 + j]) * move[12] + move[9 + j])
        : (p) => [p[0], p[1], p[2]];
    // Then as `matrix`, four by four and column by column, puts it.
    const place = matrix ? (p) => { const q = own(p); return [0, 1, 2].map((j) => matrix[j] * q[0] + matrix[4 + j] * q[1] + matrix[8 + j] * q[2] + matrix[12 + j]); } : own;
    const origin = place([0, 0, 0]);
    // A vector, with its length.
    const turn = (v) => place(v).map((x, j) => x - origin[j]);
    const scale = move ? Math.abs(move[12]) : 1;
    const vertices = many(() => place(take(3)));
    const helix = (n) => ({ centre: place(n), major: turn(n.subarray(3)), minor: turn(n.subarray(6)), pitch: turn(n.subarray(9)), axis: turn(n.subarray(12)), taper: n[15] });
    const curve = () => {
        const kind = next();
        const n = take(next());
        if (kind === 1) return { kind: 'line' };
        if (kind === 2) return { kind: 'ellipse', centre: place(n), major: turn(n.subarray(3)), minor: turn(n.subarray(6)) };
        if (kind === 3) {
            const points = [];
            for (let k = 2 + n[1]; k < n.length; k += 4) points.push([...place(n.subarray(k)), n[k + 3]]);
            return { kind: 'spline', degree: n[0], knots: [...n.subarray(2, 2 + n[1])], points };
        }
        if (kind === 4) return { kind: 'helix', ...helix(n) };
        return kind === 5 ? { kind: 'line', point: place(n), direction: turn(n.subarray(3)) } : null;
    };
    const known = (made) => (made.curve === null || made.under === null ? null : made);
    const surface = () => {
        const kind = next();
        const n = take(next());
        if (kind === 1) return { kind: 'plane', point: place(n), normal: turn(n.subarray(3)) };
        if (kind === 2) return { kind: 'cone', centre: place(n), axis: turn(n.subarray(3)), major: turn(n.subarray(6)), sine: n[9], cosine: n[10], ratio: n[11] };
        if (kind === 3) return { kind: 'sphere', centre: place(n), radius: n[3] * scale };
        if (kind === 4) return { kind: 'torus', centre: place(n), axis: turn(n.subarray(3)), major: n[6] * scale, minor: n[7] * scale, across: n.length > 8 ? turn(n.subarray(8)) : null };
        if (kind === 5) return { kind: 'helix', ...helix(n), away: n[16], along: n[17] * scale };
        // Those made of a curve or another surface have it next.
        if (kind === 7) return known({ kind: 'swept', along: turn(n), curve: curve() });
        // (Parasolid's go along the curve and then round, which faces the
        // other way from round and then along.)
        if (kind === 8) return known({ kind: 'spun', point: place(n), axis: turn(n.subarray(3)), curve: curve(), turned: true });
        if (kind === 9) return known({ kind: 'offset', distance: n[0] * scale, under: surface() });
        if (kind !== 6) return null;
        // Turned over or not, then the numbers spline_surface() takes.
        let k = 3;
        const run = () => { const list = [...n.subarray(k + 1, k + 1 + n[k])]; k += 1 + n[k]; return list; };
        const uKnots = run();
        const vKnots = run();
        const [columns, rows] = n.subarray(k, k + 2);
        const points = Array.from({ length: columns }, (_, i) => Array.from({ length: rows }, (__, j) => {
            const p = n.subarray(k + 2 + (i * rows + j) * 5);
            return [...place(p), p[3]];
        }));
        return { kind: 'spline', turned: Boolean(n[0]), degrees: [n[1], n[2]], knots: [uKnots, vKnots], points };
    };
    const edges = many(() => {
        const [a, b, from, to] = take(4);
        return { a, b, from, to, curve: curve() };
    });
    const shells = many(() => {
        const lump = next();
        return { lump, faces: many(() => ({ reversed: Boolean(next()), surface: surface(), loops: many(() => many(() => ({ edge: next(), backwards: Boolean(next()) }))) })) };
    });
    // Some also say how far edges can be from the faces beside them.
    const loose = at < numbers.length ? next() * scale : 0;
    return { vertices, edges, shells, ...(loose ? { loose } : {}) };
}

// Several bodies' shapes as one, where a file draws them as one.
export function joinShapes(shapes) {
    const whole = { vertices: [], edges: [], shells: [] };
    let lumps = 0;
    for (const { vertices, edges, shells } of shapes) {
        const [v, e, l] = [whole.vertices.length, whole.edges.length, lumps];
        for (const p of vertices) whole.vertices.push(p);
        for (const edge of edges) whole.edges.push({ ...edge, a: edge.a + v, b: edge.b + v });
        for (const shell of shells) {
            whole.shells.push({ lump: shell.lump + l, faces: shell.faces.map((face) => ({ ...face, loops: face.loops.map((loop) => loop.map((one) => ({ ...one, edge: one.edge + e }))) })) });
            lumps = Math.max(lumps, shell.lump + l + 1);
        }
    }
    const loose = Math.max(...shapes.map((shape) => shape.loose || 0));
    if (loose > 0) whole.loose = loose;
    return whole;
}
