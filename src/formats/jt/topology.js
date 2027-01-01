// How a mesh's triangles join, since version 9: not as lists of corners, but as
// how many sides each triangle and how many neighbours each point has, in the
// order that a walk over the mesh comes to them. This goes the same walk.
//
// What is walked over is the mesh turned inside out (its dual): a `vertex` here
// is a triangle of the mesh and a `face` a point of it. A mesh with a border is
// closed by triangles of its own over it, which belong to no group.

import { numbers } from './packets.js';

const DAMAGED = "it's damaged: a mesh in it doesn't join up";
const fail = () => { throw new Error(DAMAGED); };

// More corners than this in one mesh are more than a page can hold.
const MOST = 1 << 25;
// Which of the unfinished faces is next is chosen from this many.
const WINDOW = 16;

// The lists that say how to walk, and what each step finds.
export function readWalk(cursor) {
    const eight = (from) => Array.from({ length: 8 }, () => numbers(cursor, from));
    const degrees = eight();
    const valences = numbers(cursor);
    const groups = numbers(cursor);
    const flags = numbers(cursor, 'last');
    const masks = eight();
    // The longest of the short masks go on in these, 32 bits on, or before
    // version 10 two lots of 30 and the last 4.
    const more = [numbers(cursor)];
    if (cursor.major < 10) more.push(numbers(cursor));
    const long = cursor.words(cursor.count(4));
    const splits = numbers(cursor, 'last');
    const places = numbers(cursor);
    cursor.u32();
    return { degrees, valences, groups, flags, masks, more, long, splits, places };
}

// The mesh's polygons: { groups, starts, points, records }. Polygon k is in
// groups[k] and has its corners from starts[k] on, each with the number of its
// point and of its record (normals and the like), -1 where it has none.
export function walk({ degrees, valences, groups, masks, more, long, splits, places }, major) {
    // A vertex: how many faces round it, where they are in vertexFaces.
    const vertexFaces = [];
    const vertexAt = [];
    // A face: how many vertices round it, where they are in faceVertices, how
    // many of them aren't known yet, and the first that isn't.
    const faceVertices = [];
    const faceRecords = [];
    const faceAt = [];
    const degreeOf = [];
    const emptyIn = [];
    const firstEmpty = [];
    const done = [];
    // The faces that aren't finished, and the next record to hand out.
    let active = [];
    let record = 0;
    const used = { degrees: new Array(8).fill(0), masks: new Array(8).fill(0), long: 0, splits: 0 };

    const faceOf = (vertex, k) => vertexFaces[vertexAt[vertex] + k];
    const vertexOf = (face, k) => faceVertices[faceAt[face] + k];
    const next = (k, count) => (k === count - 1 ? 0 : k + 1);
    const before = (k, count) => (k ? k - 1 : count - 1);
    const placeOf = (face, vertex) => {
        for (let k = faceAt[face], end = k + degreeOf[face]; k < end; k++) if (faceVertices[k] === vertex) return k - faceAt[face];
        return fail();
    };
    const sideOf = (vertex, face) => {
        for (let k = vertexAt[vertex], end = k + valences[vertex]; k < end; k++) if (vertexFaces[k] === face) return k - vertexAt[vertex];
        return fail();
    };

    const newVertex = () => {
        const vertex = vertexAt.length;
        if (vertex >= valences.length) return -1;
        const valence = valences[vertex];
        if (valence < 0 || vertexFaces.length + valence > MOST) fail();
        vertexAt.push(vertexFaces.length);
        for (let k = 0; k < valence; k++) vertexFaces.push(-1);
        return vertex;
    };

    // Which of the eight lists the next face's degree is in goes by what is
    // known round the vertex already.
    const listFor = (vertex) => {
        const valence = valences[vertex];
        if (valence !== 3 && valence !== 4) return valence === 5 ? 6 : 7;
        let more = 0;
        for (let k = 0; k < valence; k++) {
            const face = faceOf(vertex, k);
            if (face >= 0) more += degreeOf[face] - (valence === 3 ? 6 : 4);
        }
        return (valence === 3 ? 1 : 4) + Math.sign(more);
    };

    // Whether each vertex of a face has another record than the one before.
    const maskFor = (degree) => {
        if (degree > 64) {
            const from = used.long;
            used.long += Math.ceil(degree / 32);
            if (used.long > long.length) fail();
            return (k) => (long[from + (k >> 5)] >>> (k & 31)) & 1;
        }
        const list = Math.min(7, Math.max(0, degree - 2));
        const at = used.masks[list]++;
        if (at >= masks[list].length) fail();
        const word = masks[list][at];
        const size = major < 10 ? 30 : 32;
        return (k) => (list < 7 ? (k < 32 ? word >>> k : 0) : k < size ? word >>> k : (more[Math.floor(k / size) - 1]?.[at] ?? 0) >>> (k % size)) & 1;
    };

    // The next face, or -1 for one that is there already.
    const newFace = (vertex) => {
        const list = listFor(vertex);
        const at = used.degrees[list]++;
        if (at >= degrees[list].length) fail();
        const degree = degrees[list][at];
        if (!degree) return -1;
        if (degree < 0 || faceVertices.length + degree > MOST) fail();
        const face = faceAt.length;
        faceAt.push(faceVertices.length);
        degreeOf.push(degree);
        emptyIn.push(degree);
        firstEmpty.push(0);
        done.push(false);
        const marked = maskFor(degree);
        let count = 0;
        for (let k = 0; k < degree; k++) count += marked(k);
        // (Those before the first that is marked have the last one's.)
        let own = record + count - 1;
        for (let k = 0; k < degree; k++) {
            if (marked(k)) own = own === record + count - 1 ? record : own + 1;
            faceVertices.push(-1);
            faceRecords.push(count ? own : -1);
        }
        record += count;
        return face;
    };

    const put = (face, k, vertex) => {
        const at = faceAt[face] + k;
        if (k >= degreeOf[face]) fail();
        if (faceVertices[at] !== vertex) emptyIn[face]--;
        faceVertices[at] = vertex;
    };
    // Joins a vertex, where `face` is the one at `side` of it, into that face,
    // and with that into those that lie on past the two next to it there.
    const join = (vertex, side, face, k) => {
        put(face, k, vertex);
        const valence = valences[vertex];
        const last = vertexOf(face, before(k, degreeOf[face]));
        if (last !== -1) {
            const at = vertexAt[vertex] + next(side, valence);
            if (vertexFaces[at] === -1) vertexFaces[at] = faceOf(last, before(sideOf(last, face), valences[last]));
        }
        const coming = vertexOf(face, next(k, degreeOf[face]));
        if (coming !== -1) {
            const at = vertexAt[vertex] + before(side, valence);
            if (vertexFaces[at] === -1) vertexFaces[at] = faceOf(coming, next(sideOf(coming, face), valences[coming]));
        }
    };

    const activate = (vertex, side) => {
        const face = newFace(vertex);
        if (face >= 0) {
            vertexFaces[vertexAt[vertex] + side] = face;
            put(face, 0, vertex);
            active.push(face);
            return;
        }
        const back = splits[used.splits];
        const k = places[used.splits++];
        if (!(back > 0 && back <= active.length && k >= 0)) fail();
        const other = active[active.length - back];
        vertexFaces[vertexAt[vertex] + side] = other;
        join(vertex, side, other, k);
    };

    // Fills in the faces round a new vertex: those that what is known already
    // leads to, both ways round, and then new ones.
    const surround = (vertex, k) => {
        const valence = valences[vertex];
        let low = 1;
        for (let [face, at] = [faceOf(vertex, 0), k]; low < valence && faceOf(vertex, low) !== -1; low++) {
            at = before(at, degreeOf[face]);
            const beside = vertexOf(face, at);
            if (beside === -1) break;
            face = faceOf(vertex, low);
            at = before(placeOf(face, beside), degreeOf[face]);
            join(vertex, low, face, at);
        }
        let high = valence - 1;
        for (let [face, at] = [faceOf(vertex, 0), k]; high >= low && faceOf(vertex, high) !== -1; high--) {
            at = next(at, degreeOf[face]);
            const beside = vertexOf(face, at);
            if (beside === -1) break;
            face = faceOf(vertex, high);
            at = next(placeOf(face, beside), degreeOf[face]);
            join(vertex, high, face, at);
        }
        for (; low <= high; low++) activate(vertex, low);
    };

    const finish = (face) => {
        for (;;) {
            let k = firstEmpty[face];
            while (k < degreeOf[face] && vertexOf(face, k) !== -1) k++;
            firstEmpty[face] = k;
            if (k === degreeOf[face]) return;
            const vertex = newVertex();
            if (vertex < 0 || !valences[vertex]) fail();
            vertexFaces[vertexAt[vertex]] = face;
            join(vertex, 0, face, k);
            surround(vertex, k);
        }
    };

    // The newest of those with the fewest empty places.
    const nextActive = () => {
        while (active.length && done[active[active.length - 1]]) active.pop();
        let best = -1;
        for (let k = active.length - 1; k >= Math.max(0, active.length - WINDOW); k--) {
            const face = active[k];
            if (done[face]) active.splice(k, 1);
            else if (best < 0 || emptyIn[face] < emptyIn[best]) best = face;
        }
        return best;
    };

    for (let vertex = newVertex(); vertex >= 0; vertex = newVertex()) {
        active = [];
        for (let k = 0; k < valences[vertex]; k++) activate(vertex, k);
        for (let face = nextActive(); face >= 0; face = nextActive()) {
            finish(face);
            done[face] = true;
        }
    }

    const out = { groups: [], starts: [], points: [], records: [] };
    for (let vertex = 0; vertex < valences.length; vertex++) {
        if (!(groups[vertex] >= 0)) continue;
        out.groups.push(groups[vertex]);
        out.starts.push(out.points.length);
        for (let k = 0; k < valences[vertex]; k++) {
            const face = faceOf(vertex, k);
            if (face < 0) fail();
            out.points.push(face);
            out.records.push(faceRecords[faceAt[face] + placeOf(face, vertex)]);
        }
    }
    out.starts.push(out.points.length);
    return out;
}
