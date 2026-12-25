// The Assembly workbench's joints.

import { IDENTITY, invert, multiply } from './matrices.js';
import { isContainer } from './shapes.js';
import { MM } from './units.js';
import { childOf, childrenOf, enumeration, flag, number, placementMatrix } from './xml.js';

// FreeCAD's Assembly workbench (1.0 on) keeps its joints as Python features
// (JointObject.py's Joint): JointType names the kind, and each side has a
// Reference (a link to an object, with the path to a face, an edge or a
// vertex) and a Placement, the joint's coordinate system in the coordinates
// of the object that path leads to (a body, a plain shape or a link). FreeCAD
// 1.0 links each reference from the assembly, with the whole path; later
// versions link the moving part itself. A grounded part has a GroundedJoint
// with ObjectToGround. In unc's terms: the components the joint joins,
// and its frame in centimetres.
const JOINT_TYPES = ['Fixed', 'Revolute', 'Cylindrical', 'Slider', 'Ball', 'Distance', 'Parallel', 'Perpendicular', 'Angle', 'RackPinion', 'Screw', 'Gears', 'Belt'];
const JOINT_KINDS = { Fixed: 'fastened', Revolute: 'revolute', Cylindrical: 'cylindrical', Slider: 'slider', Ball: 'ball' };
const ELEMENT = /^(Face|Edge|Vertex)\d+$|^$/;

// A joint's limits (FreeCAD 1.0 on): EnableAngleMin and AngleMin (degrees)
// and the rest, on how far the second coordinate system has turned about the
// first's z axis and slid along it. FreeCAD measures them from where the two
// coordinate systems coincide; unc measures from where the parts are drawn,
// so the value as drawn is taken off. Revolute and cylindrical joints have
// angle limits, slider and cylindrical ones length limits.
function limitsOf(object, type, drawn) {
    const range = (kind, now, scale) => {
        const end = (side) => {
            const on = object.properties.get(`Enable${kind}${side}`);
            const value = number(object.properties.get(`${kind}${side}`));
            return on && flag(on) && Number.isFinite(value) ? value * scale : null;
        };
        let [min, max] = [end('Min'), end('Max')];
        if (min === null && max === null) return null;
        // FreeCAD swaps ends given the wrong way round.
        if (min !== null && max !== null && min > max) [min, max] = [max, min];
        // A turn as drawn is read within half a turn; a range beyond that
        // (0 to 270 degrees, say) holds it a whole turn on.
        if (kind === 'Angle') {
            if (min !== null && now < min - 1e-9) now += 2 * Math.PI * Math.ceil((min - now) / (2 * Math.PI) - 1e-9);
            if (max !== null && now > max + 1e-9 && (min === null || now - 2 * Math.PI >= min - 1e-9)) now -= 2 * Math.PI * Math.ceil((now - max) / (2 * Math.PI) - 1e-9);
        }
        return [min === null ? null : min - now, max === null ? null : max - now];
    };
    const turn = type === 'revolute' || type === 'cylindrical' ? range('Angle', Math.atan2(drawn[4] - drawn[1], drawn[0] + drawn[5]), Math.PI / 180) : null;
    const slide = type === 'slider' || type === 'cylindrical' ? range('Length', drawn[11] * MM, MM) : null;
    return turn || slide ? { turn, slide } : null;
}

export function readJoints(objects, order, { components, componentFor, partOf, partMatrix, placementOf, toCm }) {
    const joints = [];
    const grounded = [];
    const python = (object) => childOf(object.properties.get('Proxy'), 'Python')?.attrs.class || '';
    const suppressed = (object) => {
        const off = object.properties.get('Suppressed');
        const on = object.properties.get('Activated');
        return Boolean((off && flag(off)) || (on && !flag(on)));
    };
    const isAssembly = (name) => objects.get(name)?.type.startsWith('Assembly::AssemblyObject');
    const indexOf = (name) => {
        if (!name) return null;
        const k = components.indexOf(componentFor(name));
        return k > 0 ? k : null;
    };
    // The moving part a reference leads to, and the reference object's
    // placement in the document (millimetres).
    const side = (property) => {
        const link = childOf(property, 'XLink') || childOf(property, 'LinkSub');
        const name = link?.attrs.name || link?.attrs.value;
        if (!name || !objects.has(name) || link.attrs.file) return null;
        const sub = link.attrs.sub ?? childrenOf(link, 'Sub').map((s) => s.attrs.value)[0] ?? '';
        const path = sub.split('.');
        if (ELEMENT.test(path[path.length - 1])) path.pop();
        let moving = name;
        let matrix;
        let chain;
        if (isAssembly(name)) {
            // From the assembly: the path's first name is the moving part,
            // unless it is an assembly inside this one.
            matrix = partMatrix(name);
            chain = path;
            moving = path.find((step) => objects.has(step) && !isAssembly(step)) || null;
        } else {
            matrix = partMatrix(partOf(name));
            chain = [name, ...path];
        }
        // Down the path to the object the placement is in: a link or a body
        // or a plain shape ends it (an assembly or part carries on).
        let skip = null;
        for (const step of chain) {
            const object = objects.get(step);
            if (!object) break;
            if (step === skip) continue;
            if (/^App::Link/.test(object.type)) {
                const target = childOf(object.properties.get('LinkedObject'), 'XLink') || childOf(object.properties.get('LinkedObject'), 'Link');
                matrix = multiply(matrix, placementMatrix(object.properties.get('LinkPlacement')) || placementOf(step));
                skip = target?.attrs.name || target?.attrs.value || null;
                if (!isContainer(objects.get(skip)?.type || '')) break;
                continue;
            }
            matrix = multiply(matrix, placementOf(step));
            if (!isContainer(object.type) && !isAssembly(step)) break;
        }
        return { moving, matrix };
    };
    for (const name of order) {
        const object = objects.get(name);
        if (!object || !/^App::FeaturePython/.test(object.type) || suppressed(object)) continue;
        const kind = python(object);
        if (kind === 'GroundedJoint' || object.properties.has('ObjectToGround')) {
            const target = childOf(object.properties.get('ObjectToGround'), 'Link')?.attrs.value
                || childOf(object.properties.get('ObjectToGround'), 'XLink')?.attrs.name;
            const k = indexOf(target);
            if (k !== null && !grounded.includes(k)) grounded.push(k);
            continue;
        }
        if (!object.properties.has('JointType') || !object.properties.has('Reference1')) continue;
        const { index, name: chosen } = enumeration(object.properties.get('JointType'));
        const typeName = chosen || JOINT_TYPES[index] || 'Joint';
        const one = side(object.properties.get('Reference1'));
        const two = side(object.properties.get('Reference2'));
        if (!one || !two) continue;
        const a = indexOf(one.moving);
        const b = indexOf(two.moving);
        if (a === null && b === null) continue;
        const first = multiply(one.matrix, placementMatrix(object.properties.get('Placement1')) || IDENTITY);
        const frame = toCm(first);
        const kind2 = JOINT_KINDS[typeName] || 'other';
        // The second coordinate system seen from the first, as drawn (mm).
        const drawn = multiply(invert(first), multiply(two.matrix, placementMatrix(object.properties.get('Placement2')) || IDENTITY));
        const limits = limitsOf(object, kind2, drawn);
        joints.push({
            name: object.label,
            type: kind2,
            label: kind2 === 'other' ? `${typeName.replace(/([a-z])([A-Z])/g, '$1 $2')} joint, not followed here` : null,
            a, b,
            origin: [frame[3], frame[7], frame[11]],
            // The frame's axes, as columns of its rotation (toCm scales them).
            x: [frame[0] / MM, frame[4] / MM, frame[8] / MM],
            z: [frame[2] / MM, frame[6] / MM, frame[10] / MM],
            ...(limits ? { limits } : {}),
        });
    }
    return { joints, grounded };
}
