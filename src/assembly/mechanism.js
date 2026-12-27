// How an assembly's parts may move: which components move as one, which
// joint holds each group of them, and the solver that keeps every joint
// together while one is dragged.
//
// design.joints lists joints between components: a type, the two components'
// indexes (null for the ground) and the joint's frame (origin, z, x) in the
// design's coordinates. Components fastened together move as one cluster.
// Dragging one moves it as near the pointer as its joints allow, and every
// cluster joined to it, directly, through others or by a gear, rack or screw
// relation (design.relations), moves too so each joint still holds. A joint
// may have limits ({ turn, slide }, each [min, max] from where it was drawn),
// and a drag stops where one is reached. design.carried lists components that
// go where another does ([one, the other], by index), with no joint of their own.

import { add, cross, distance, dot, scale, unit } from '../core/vectors.js';
import { createSolver, invert, IDENTITY, limitsOf, multiply, past, turnAbout } from './solver.js';

// Past this many parts moving together, solving each pointer move would
// stall the page.
const SOLVE_LIMIT = 50;

// What each joint lets a part do, along and about its frame's x, y and z.
const DOF = {
    fastened: { move: [0, 0, 0], turn: [0, 0, 0], label: 'Fastened' },
    revolute: { move: [0, 0, 0], turn: [0, 0, 1], label: 'Revolute' },
    slider: { move: [0, 0, 1], turn: [0, 0, 0], label: 'Slider' },
    cylindrical: { move: [0, 0, 1], turn: [0, 0, 1], label: 'Cylindrical' },
    pinSlot: { move: [1, 0, 0], turn: [0, 0, 1], label: 'Pin slot' },
    planar: { move: [1, 1, 0], turn: [0, 0, 1], label: 'Planar' },
    ball: { move: [0, 0, 0], turn: [1, 1, 1], label: 'Ball' },
    // A line of one part along a plane of the other, across x; and two
    // directions side by side. Neither is a joint in any CAD program, but a
    // constraint can hold no more than that.
    along: { move: [0, 1, 1], turn: [1, 0, 1], label: 'Along a plane' },
    parallel: { move: [1, 1, 1], turn: [0, 0, 1], label: 'Parallel' },
};

// A joint's frame as a 4x4 in column order.
function frameOf(joint) {
    const z = unit(joint.z);
    const x = unit(add(joint.x, scale(z, -dot(joint.x, z))));
    return [...x, 0, ...cross(z, x), 0, ...z, 0, ...joint.origin, 1];
}

// The box around some components' bodies, as { min, max }, or null.
function boxOf(components) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const component of components) {
        for (const { triangles } of component.bodies) {
            for (let k = 0; k + 2 < triangles.length; k += 3) {
                for (let a = 0; a < 3; a++) {
                    min[a] = Math.min(min[a], triangles[k + a]);
                    max[a] = Math.max(max[a], triangles[k + a]);
                }
            }
        }
    }
    return min[0] > max[0] ? null : { min, max };
}

// The mechanism of a design, or null when it has no joints.
//
// The solver wants to know where each cluster's middle is and how big the
// whole is, which it works out from the bodies unless told: `centre(indexes)`
// gives the middle of some components, `size` the length of the whole's
// diagonal.
export function createMechanism(design, { centre = null, size = null } = {}) {
    const joints = (design.joints || []).filter((joint) => joint && (joint.a !== joint.b));
    const components = design.components || [];
    if (!joints.length || !components.length) return null;
    // Clusters: components joined by fastened joints, by union-find.
    const parent = components.map((_, k) => k);
    const find = (k) => (parent[k] === k ? k : (parent[k] = find(parent[k])));
    const key = (index) => (index === null || index === undefined ? -1 : find(index));
    for (const joint of joints) {
        if (joint.type === 'fastened' && joint.a !== null && joint.b !== null) parent[find(joint.a)] = find(joint.b);
    }
    for (const [one, other] of design.carried || []) parent[find(one)] = find(other);
    const clusters = new Map();
    components.forEach((_, k) => {
        if (!k) return; // the root component's own bodies stay put
        const c = find(k);
        if (!clusters.has(c)) clusters.set(c, { index: clusters.size, components: [], joint: null, parent: null, children: [], locked: false, extra: [] });
        clusters.get(c).components.push(k);
    });
    const grounded = new Set((design.grounded || []).map((k) => find(k)));
    // The root component's own bodies stay put, and so does what is
    // fastened to them.
    grounded.add(find(0));
    // A joint to the ground (null) grounds its other side when fastened.
    for (const joint of joints) {
        if (joint.type !== 'fastened') continue;
        if (joint.a === null && joint.b !== null) grounded.add(find(joint.b));
        if (joint.b === null && joint.a !== null) grounded.add(find(joint.a));
    }
    const links = joints.filter((joint) => joint.type !== 'fastened' || joint.a === null || joint.b === null)
        .map((joint) => ({ ...joint, source: design.joints.indexOf(joint), ka: key(joint.a), kb: key(joint.b), frame: frameOf(joint) }))
        .filter((joint) => joint.ka !== joint.kb);
    // Out from the ground: the first joint to reach a cluster is its own; any
    // more joints between placed clusters must agree with it (two hinges on
    // one axis do), or the cluster is locked.
    const placed = new Set();
    const queue = [];
    const root = (c) => { placed.add(c); queue.push(c); };
    for (const c of grounded) if (clusters.has(c)) { clusters.get(c).locked = true; root(c); }
    for (const link of links) {
        if (link.ka === -1 && clusters.has(link.kb) && !placed.has(link.kb)) { clusters.get(link.kb).joint = link; root(link.kb); }
        if (link.kb === -1 && clusters.has(link.ka) && !placed.has(link.ka)) { clusters.get(link.ka).joint = link; root(link.ka); }
    }
    const walk = () => {
        while (queue.length) {
            const c = queue.shift();
            for (const link of links) {
                const other = link.ka === c ? link.kb : link.kb === c ? link.ka : null;
                if (other === null || other === -1 || !clusters.has(other)) continue;
                const cluster = clusters.get(other);
                if (!placed.has(other)) {
                    cluster.joint = link;
                    cluster.parent = c;
                    clusters.get(c)?.children.push(other);
                    placed.add(other);
                    queue.push(other);
                } else if (cluster.joint !== link && clusters.get(c)?.joint !== link && cluster.parent !== null
                    && cluster.parent !== c && clusters.get(c)?.parent !== other) {
                    cluster.extra.push(link);
                }
            }
        }
    };
    walk();
    // What is left floats free, carrying what hangs off it.
    for (const c of clusters.keys()) if (!placed.has(c)) { root(c); walk(); }

    // The solver: each cluster a part, each joint between clusters (or to
    // the ground) a joint, the relations between them.
    const list = [...clusters.values()];
    const partOf = (k) => (clusters.has(k) ? clusters.get(k).index : null);
    centre ||= (indexes) => {
        const box = boxOf(indexes.map((k) => components[k]));
        return box ? scale(add(box.min, box.max), 0.5) : [0, 0, 0];
    };
    if (size === null) {
        const box = boxOf(components);
        size = (box ? distance(box.min, box.max) : 1) || 1;
    }
    const solverJoints = [];
    const bySource = new Map();
    for (const link of links) {
        const a = partOf(link.ka);
        const b = partOf(link.kb);
        if (a === b) continue;
        bySource.set(link.source, solverJoints.length);
        solverJoints.push({ a, b, type: link.type, frame: link.frame.slice(), limits: link.limits || null });
    }
    const relations = (design.relations || [])
        .map((r) => ({ ...r, first: bySource.get(r.first), second: bySource.get(r.second) }))
        .filter((r) => r.first !== undefined && r.second !== undefined);
    const solver = list.length ? createSolver({
        parts: list.length,
        fixed: list.filter((cluster) => cluster.locked).map((cluster) => cluster.index),
        joints: solverJoints,
        relations,
        centres: list.map((cluster) => centre(cluster.components)),
        size,
    }) : null;
    return {
        // Each { index, components (indexes), locked, joint, extra }.
        clusters: list,
        // The cluster a component is in; null for the root component.
        clusterOf: (component) => (component > 0 ? clusters.get(find(component)) || null : null),
        // The indexes of every component that moves with a cluster: its own
        // and those of every cluster hanging off it.
        movers(cluster) {
            const out = [];
            const visit = (c) => { out.push(...c.components); c.children.forEach((k) => visit(clusters.get(k))); };
            visit(cluster);
            return out;
        },
        // Whether a drag of this cluster goes through the solver: not when so
        // many parts move with it that each pointer move would stall.
        solves: (cluster) => Boolean(solver) && solver.reach(cluster.index).length <= SOLVE_LIMIT,
        // What a cluster's joint lets it do: null for no joint (it moves
        // freely), { locked, label } where it can't move, { free, label } for
        // a joint that isn't enforced, else { move, turn, label, name, frame,
        // limits } with the frame where the parts were drawn, and limits
        // ({ turn, slide }) or null. `solved` false says the
        // solver isn't to be used, which locks a part joined in a loop: only
        // the solver can move it without pulling a joint apart.
        motion(cluster, { solved = this.solves(cluster) } = {}) {
            if (cluster.locked) return { locked: true, label: cluster.joint ? DOF[cluster.joint.type]?.label : 'Grounded' };
            if (cluster.extra.length && !solved) return { locked: true, label: 'Closed loop' };
            const { joint } = cluster;
            if (!joint) return null;
            const dof = DOF[joint.type];
            if (!dof) return { free: true, label: joint.label || 'Not enforced' };
            return { ...dof, name: joint.name, frame: joint.frame, limits: limitsOf(joint) };
        },
        // Every cluster's new pose after dragging cluster number `index`, from
        // the poses now. A pose is a 4x4 in column order from where the parts
        // were drawn. The goal is { local, point, turn }: the point grabbed,
        // in the cluster's drawn coordinates, where it should go, and the
        // rotation wanted (a 4x4) or null.
        drag: (poses, index, goal) => solver.drag(poses, index, goal),
        // For a drag the solver doesn't follow: the move (a 4x4, column
        // order, in the design's coordinates) that brings cluster number
        // `index`, and what moves with it, back within its own joint's
        // limits, given every cluster's pose now; null when it is within
        // them. Turns are read within half a turn here.
        limit(poses, index) {
            const cluster = list[index];
            const link = cluster?.joint;
            const limits = link && limitsOf(link);
            if (!limits) return null;
            const poseOf = (k) => (k === -1 ? IDENTITY : poses[clusters.get(k).index]);
            const a = multiply(poseOf(link.ka), link.frame);
            const m = multiply(invert(a), multiply(poseOf(link.kb), link.frame));
            const turn = limits.turn ? past(turnAbout(m), limits.turn) : 0;
            const slide = limits.slide ? past(m[14], limits.slide) : 0;
            if (!turn && !slide) return null;
            // Turned back and slid back along the joint's axis, as the second
            // side sees it from the first; the other way for the first side.
            const c = Math.cos(turn);
            const s = Math.sin(turn);
            const back = multiply(multiply(a, [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, -slide, 1]), invert(a));
            return clusters.get(link.kb) === cluster ? back : invert(back);
        },
        // Forgets what the last drags learned, once the parts are put back.
        reset() { solver?.reset(); },
    };
}
