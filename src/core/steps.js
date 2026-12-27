// What each timeline step is, for the page to show: its kind (which picks an
// icon), its title, its settings, and a label for each parameter. A format
// that saves these gives them itself; the rest are worked out here, from the
// step's name and which parameters it has.

// Fusion names a feature after its type in the user's language, so the type
// is read from the name. The common languages are covered; the rest get the
// generic icon.
const KINDS = [
    ['sketch', /sketch|schizzo|skizze|esquisse|croquis|boceto|esbo|szkic/],
    ['extrude', /extru|estrus|wyci/],
    ['revolve', /revol|rivolu|rotation|drehen/],
    ['hole', /hole|forat|bohr|per[cç]age|trou|agujero|furo|otw/],
    ['fillet', /fillet|raccord|verrund|cong[ée]|empalme|arredond|zaokr/],
    ['chamfer', /chamfer|smuss|fase|chanfr|chafl/],
    ['combine', /combin|kombin|po[lł][aą]cz/],
    ['moveFace', /^moveface/],
    ['offsetFaces', /offsetface|pressp|press pull/],
    ['deleteFace', /deleteface|^delete/],
    ['jointOrigin', /jointorigin/],
    ['joint', /joint|as-built|assemble|rigid/],
    ['motion', /motionlink|motion/],
    ['move', /(?<!re)move|sposta|verschieb|d[ée]plac|mover|przesu/],
    ['split', /split|divid|teil|scinder|divis|podzi/],
    ['mirror', /mirror|specchi|spiegel|sym[ée]tr|simetr|lustr/],
    ['pattern', /pattern|serie|muster|r[ée]seau|patr[oó]n|padr[aã]o|szyk/],
    ['shell', /shell|gusci|wandung|coque|vaciado|casca|skorup/],
    ['sweep', /sweep|ausf[uü]hr|balay|barrido|varred/],
    ['loft', /loft|erhebung|lissage|solevaci|transi/],
    ['draft', /draft|formschr|d[ée]pouille|desmold|sformo/],
    ['scale', /scale|skalier|[ée]chelle|escala|scala/],
    ['emboss', /emboss|pr[aä]g|bossel|relieve/],
    ['primitive', /primitive|^sphere|^box$|^cylinder|^torus|^coil/],
    ['base', /base ?feature|basisel|fonction de base/],
    ['component', /createcomponent|^component/],
    ['canvas', /canvas|decal|leinwand|toile|lienzo/],
    // A construction plane ("WorkPlane1" in the file).
    ['plane', /^(work|construction)?plane$|^ebene$|^piano$|^plan$|^plano$/],
];

const TITLES = {
    sketch: 'Sketch', extrude: 'Extrude', revolve: 'Revolve', hole: 'Hole', fillet: 'Fillet', chamfer: 'Chamfer',
    combine: 'Combine', move: 'Move/Copy', moveFace: 'Move Face', offsetFaces: 'Offset Faces', deleteFace: 'Delete Face',
    split: 'Split', mirror: 'Mirror', pattern: 'Pattern', shell: 'Shell', sweep: 'Sweep', loft: 'Loft', draft: 'Draft',
    scale: 'Scale', emboss: 'Emboss', primitive: 'Primitive', base: 'Base Feature', component: 'New Component',
    joint: 'Joint', jointOrigin: 'Joint Origin', motion: 'Motion Link', canvas: 'Canvas', plane: 'Construction Plane',
    other: 'Feature',
};

const ROLES = {
    AlongDistance: 'Distance', TaperAngle: 'Taper Angle', HoleDiameter: 'Diameter', HoleDepth: 'Depth', TipAngle: 'Tip Angle',
    countU: 'Quantity', CountV: 'Quantity (direction 2)', uSpaceDistance: 'Distance', vSpaceDistance: 'Distance (direction 2)',
    ProfileOffset: 'Offset',
};

// A parameter's role as Fusion's dialogs label it.
function roleLabel(role) {
    if (ROLES[role]) return ROLES[role];
    const pattern = role.match(/^([RC])-Pattern(\d+)-([uv])(Count|Distance)$/);
    if (pattern) {
        const what = pattern[4] === 'Count' ? 'Quantity' : 'Distance';
        return `${pattern[1] === 'R' ? 'Rectangular' : 'Circular'} Pattern ${pattern[2]}: ${what}${pattern[3] === 'v' ? ' (direction 2)' : ''}`;
    }
    const text = role.match(/^Text(\d+)-(\w+)$/);
    if (text) return `Text ${text[1]}: ${text[2]}`;
    return role.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/-(\d+)$/, ' $1');
}

function kindOf(name) {
    const lower = name.toLowerCase().replace(/\d+$/, '');
    return (KINDS.find(([, pattern]) => pattern.test(lower)) || ['other'])[0];
}

// The unit most of the design's parameters use, for showing measurements.
// Fusion stores lengths in centimetres.
export function designUnit(timeline, fallback = 'mm') {
    const counts = { mm: 0, cm: 0, in: 0 };
    if (!timeline) return fallback;
    for (const step of timeline) {
        for (const parameter of step.parameters) {
            const unit = parameter.expression.trim().match(/(mm|cm|in)$/);
            if (unit) counts[unit[1]]++;
        }
    }
    // No parameter says: the unit the file itself gives, if any.
    if (!counts.mm && !counts.cm && !counts.in) return fallback;
    return Object.keys(counts).reduce((a, b) => (counts[b] > counts[a] ? b : a), 'mm');
}

// The settings a feature's dialog shows besides its numbers. The extrude
// operation is read from the file; the rest follow from which parameters the
// feature saved, the way Fusion only saves a parameter a setting needs.
function settingsOf(step, kind) {
    const roles = step.parameters.map((parameter) => parameter.role);
    const has = (pattern) => roles.some((role) => pattern.test(role));
    const distances = step.parameters.filter((parameter) => parameter.role === 'AlongDistance');
    const out = [];
    // How far off a construction plane is has the same role.
    if (kind === 'extrude' || (distances.length && kind !== 'plane')) {
        out.push(['Type', has(/WallThickness/) ? 'Thin' : 'Solid']);
        out.push(['Start', has(/^ProfileOffset$/) ? 'Offset' : 'Profile Plane']);
        if (distances.length > 1) {
            out.push(['Direction', 'Two Sides']);
        } else if (distances.length) {
            out.push(['Direction', distances[0].expression.trim().startsWith('-') ? 'One Side (flipped)' : 'One Side']);
        }
        out.push(['Extent', distances.length ? 'Distance' : 'To Object or All']);
        if (step.operation) out.push(['Operation', step.operation]);
    } else if (kind === 'hole' || has(/^HoleDiameter$/)) {
        out.push(['Hole Type', 'Simple']);
        out.push(['Extent', has(/^HoleDepth$/) ? 'Distance' : 'All or To Object']);
        out.push(['Drill Point', has(/^TipAngle$/) ? 'Angle' : 'Flat']);
    } else if (kind === 'fillet' || has(/^Radius$/)) {
        const sets = roles.filter((role) => role === 'Radius').length;
        out.push(['Type', 'Fillet']);
        out.push(['Radius Type', 'Constant']);
        if (sets > 1) out.push(['Edge Sets', String(sets)]);
    } else if (kind === 'chamfer') {
        out.push(['Chamfer Type', has(/^Distance 2$/) ? 'Two Distances' : has(/Angle/) ? 'Distance and Angle' : 'Equal Distance']);
    } else if (kind === 'pattern' || has(/^countU$/i)) {
        if (has(/^CountV$/)) {
            out.push(['Pattern Type', 'Rectangular']);
            out.push(['Directions', 'Two']);
        } else if (has(/mirror/i) || kind === 'mirror') {
            out.push(['Pattern Type', 'Mirror']);
        }
    }
    return out;
}

// Fills in what the format didn't give.
export function describeSteps(timeline) {
    for (const step of timeline || []) {
        step.kind ||= kindOf(step.name);
        step.title ||= TITLES[step.kind];
        step.settings ||= settingsOf(step, step.kind);
        for (const parameter of step.parameters) parameter.label ??= roleLabel(parameter.role);
    }
    return timeline;
}
