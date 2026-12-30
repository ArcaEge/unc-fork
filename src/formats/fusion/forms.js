// The sculpted (T-spline) bodies of a design's Form steps.
//
// What is shaped in a form is a body of its own, which the step makes the
// solids or surfaces from that the design goes on with. Fusion shows it only
// while the form is being edited, but its scene keeps the mesh, with nothing
// there to say that it isn't shown. So the design is asked: a Form step's record
// has the ids of the bodies that were shaped in it, each after a 1. (A
// sculpted body that no step has, in a design without a history, is a body
// like any other, and is shown.)

const FORM = '6C90740C';
const SCULPTED = 'FA1F0081';
const BODIES = 'CD57BC48';

// The ids of the bodies that are only there to be shaped, by the design segment
// and its directory.
export function readFormBodies(segment, directory) {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const found = new Set();
    if (!directory) return found;
    for (const from of new Set(directory.of(FORM).map(directory.start))) {
        const end = directory.end(view.getUint32(from + 7, true));
        for (let k = from + 15; k + 9 <= end; k++) {
            if (segment[k] !== 1 || view.getUint32(k + 5, true)) continue;
            const id = view.getUint32(k + 1, true);
            if (directory.classOf(id) === SCULPTED) found.add(id);
        }
    }
    return found;
}

// Whether a component has no body of its own any more, by the list of them that
// its record leads to: how many it has is 30 bytes into that. What a form made
// can all have been used up or put in other components, and then the shapes left
// in the component's B-rep file aren't bodies that were hidden. `section` is
// where the component's record is.
export function isBare(segment, directory, section) {
    if (!directory || section < 0) return false;
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    for (let k = section + 15; k + 9 <= Math.min(segment.length, section + 200); k++) {
        if (segment[k] !== 1 || view.getUint32(k + 5, true)) continue;
        const id = view.getUint32(k + 1, true);
        if (directory.classOf(id) !== BODIES) continue;
        const from = directory.start(id);
        return directory.end(id) >= from + 34 && view.getUint32(from + 30, true) === 0;
    }
    return false;
}
