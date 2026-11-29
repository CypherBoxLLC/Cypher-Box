/**
 * Picks black or white text for a filled button from the colours it is filled with.
 *
 * The shared keyboard draws its Max key over whatever gradient the screen passes in: pink on the
 * Lightning screens, white on the Bark ones, light grey on the Strike buy screen. One fixed text
 * colour cannot suit all three, so the label is white on a dark or saturated fill and black on a
 * light one.
 */
const WHITE = '#FFFFFF';
const BLACK = '#000000';

/** Relative luminance (0 = black, 1 = white) of a #RGB, #RRGGBB, rgb() or rgba() colour; null if it is none of those. */
export function luminance(color: unknown): number | null {
    if (typeof color !== 'string') return null;
    const value = color.trim();
    let rgb: number[] | null = null;
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
    if (hex) {
        const digits = hex[1].length === 3 ? hex[1].replace(/./g, c => c + c) : hex[1];
        rgb = [0, 2, 4].map(i => parseInt(digits.slice(i, i + 2), 16));
    } else {
        const fn = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(value);
        if (fn) rgb = [Number(fn[1]), Number(fn[2]), Number(fn[3])];
    }
    if (!rgb || rgb.some(channel => channel > 255)) return null;
    const [r, g, b] = rgb.map(channel => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** White for a dark or saturated fill, black for a light one. Black when the colours cannot be read. */
export function readableTextOn(fill: readonly unknown[] | undefined): string {
    const values = (fill ?? []).map(luminance).filter((l): l is number => l !== null);
    if (values.length === 0) return BLACK;
    const average = values.reduce((sum, l) => sum + l, 0) / values.length;
    return average < 0.5 ? WHITE : BLACK;
}
