// Numbers for faces, written as colours: OpenCascade gives back a face's
// colour, but nothing else that the file says of it.

// Each of red, green and blue is one of this many.
const LEVELS = 48;
export const MOST_FACES = LEVELS ** 3 - 1;

// The records that colour the face with the number `id` as its `n`th.
export function numbered(id, n, fresh) {
    const code = n + 1;
    const [r, g, b] = [code % LEVELS, Math.floor(code / LEVELS) % LEVELS, Math.floor(code / LEVELS ** 2)].map((level) => (level / (LEVELS - 1)).toFixed(6));
    const [colour, fill, style, area, side, usage, assigned, styled] = Array.from({ length: 8 }, fresh);
    return [
        `#${colour}=COLOUR_RGB('',${r},${g},${b});`,
        `#${fill}=FILL_AREA_STYLE_COLOUR('',#${colour});`,
        `#${style}=FILL_AREA_STYLE('',(#${fill}));`,
        `#${area}=SURFACE_STYLE_FILL_AREA(#${style});`,
        `#${side}=SURFACE_SIDE_STYLE('',(#${area}));`,
        `#${usage}=SURFACE_STYLE_USAGE(.BOTH.,#${side});`,
        `#${assigned}=PRESENTATION_STYLE_ASSIGNMENT((#${usage}));`,
        `#${styled}=STYLED_ITEM('',(#${assigned}),#${id});`,
    ];
}

// A colour as the file has it, in sRGB, from the linear one OpenCascade gives.
export const asWritten = (colour) => colour && colour.map((x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));

// Which face a colour, as OpenCascade gives it, is for, or -1.
export function numberOf(colour) {
    if (!colour) return -1;
    const [r, g, b] = asWritten(colour).map((x) => Math.round(x * (LEVELS - 1)));
    return r + g * LEVELS + b * LEVELS ** 2 - 1;
}
