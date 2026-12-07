import type { TileColourStrength, TileShade } from '@rbp/types';

/**
 * A colour turned up for the Quick Pad's Bright setting (A-415): more chroma, same lightness and
 * hue, so a brown stays brown and text keeps the same black / white choice. CSS relative colour,
 * so it works on any stored colour (oklch, hex, a token) and the stored value never changes;
 * greys stay near grey because their small chroma stays small. The browser maps anything past
 * the screen's gamut back in.
 */
export const brighten = (color: string) => `oklch(from ${color} l min(calc(c * 1.7), 0.32) h)`;

/**
 * The old POS's light, cheerful tile colours (Colourful, A-415), by OKLCH hue band. Taken by eye
 * from photos of the old till, so approximate. All are light enough for near-black text.
 */
const OLD_POS = {
  red: '#f44336',
  orange: '#ffa94d',
  peach: '#ffcc80',
  yellow: '#ffe135',
  lime: '#b5d93b',
  green: '#7ccb5e',
  cyan: '#6fd3e0',
  sky: '#5dade2',
  periwinkle: '#9fa8da',
  lavender: '#b39ddb',
  pink: '#f8bbd0',
} as const;

/** Hue band (upper bound, exclusive) → palette colour; above the last band wraps to red. */
const HUE_BANDS: [number, keyof typeof OLD_POS][] = [
  [40, 'red'],
  [70, 'orange'], // browns (dark) become peach, below
  [110, 'yellow'],
  [135, 'lime'],
  [170, 'green'],
  [210, 'cyan'],
  [250, 'sky'],
  [285, 'periwinkle'],
  [320, 'lavender'],
  [355, 'pink'],
];

/** sRGB hex → OKLCH (lightness 0–1, chroma, hue in degrees). */
function hexToOklch(hex: string): [number, number, number] | null {
  const digits = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())?.[1];
  if (!digits) return null;
  const h = digits.length === 3 ? [...digits].map((c) => c + c).join('') : digits;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const mm = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * mm - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * mm + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * mm - 0.808675766 * s;
  return [L, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}

/** `oklch(L C H)` (the swatch format; L as 0–1 or %) or a hex colour → OKLCH, else null. */
function parseOklch(color: string): [number, number, number] | null {
  const m = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*(?:\/[^)]*)?\)$/i.exec(
    color.trim(),
  );
  if (m) return [Number(m[1]) / (m[2] ? 100 : 1), Number(m[3]), Number(m[4]) % 360];
  return hexToOklch(color);
}

const oldPosCache = new Map<string, string>();

/**
 * A colour snapped to the old POS palette for Colourful (A-415): greys become periwinkle, browns
 * peach, mustard yellow, olive lime… Colours it can't read (a `var(--…)` token) are lifted with
 * CSS relative colour instead.
 */
export function toOldPos(color: string): string {
  const hit = oldPosCache.get(color);
  if (hit) return hit;
  const lch = parseOklch(color);
  let out: string;
  if (!lch) {
    out = `oklch(from ${color} clamp(0.75, calc(l + 0.15), 0.9) min(calc(c * 1.4), 0.22) h)`;
  } else {
    const [l, c, h] = lch;
    if (c < 0.05) out = OLD_POS.periwinkle;
    else {
      const band = HUE_BANDS.find(([upTo]) => h < upTo)?.[1] ?? 'red';
      out = band === 'orange' && l < 0.55 ? OLD_POS.peach : OLD_POS[band];
    }
  }
  oldPosCache.set(color, out);
  return out;
}

/** The colour as the Quick Pad's colours setting draws it: as stored, brightened or snapped. */
export const strengthOf = (color: string, colours: TileColourStrength = 'soft') =>
  colours === 'bright' ? brighten(color) : colours === 'colourful' ? toOldPos(color) : color;

/**
 * Tile colours per Quick Pad tile shade (A-315). Light and Medium tint the card with the category
 * colour (share in %) and keep the normal text colour; Dark fills the tile with the category colour
 * itself, bright as on the old POS, and its text turns near-black or white, whichever reads on that
 * colour (`readableOn`). In the bill it goes a touch deeper. Bright and Colourful (A-415) change
 * the colour first, in every shade.
 */
export const tileColors = (
  shade: TileShade,
  stored: string,
  inBill: boolean,
  colours: TileColourStrength = 'soft',
) => {
  const color = strengthOf(stored, colours);
  if (shade === 'dark') {
    return {
      backgroundColor: inBill ? `color-mix(in oklab, ${color} 85%, oklch(0.2 0 0))` : color,
      pill: `color-mix(in oklab, ${color} 30%, oklch(0.15 0 0))`,
    };
  }
  const tint = shade === 'medium' ? { idle: 40, inBill: 52 } : { idle: 18, inBill: 30 };
  return {
    backgroundColor: `color-mix(in oklab, ${color} ${inBill ? tint.inBill : tint.idle}%, var(--card))`,
    pill: `color-mix(in oklab, ${color} 45%, oklch(0.2 0 0))`,
  };
};
