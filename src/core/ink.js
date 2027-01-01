// A colour dark enough to see on the viewer's pale grid; white and pale
// yellow lines would vanish.
export function readable(colour) {
    const r = colour >> 16 & 255; const g = colour >> 8 & 255; const b = colour & 255;
    const light = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    if (light <= 0.62) return colour;
    const k = 0.62 / light;
    return (Math.round(r * k) << 16) | (Math.round(g * k) << 8) | Math.round(b * k);
}
