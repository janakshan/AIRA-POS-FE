const LIGHT_TEXT = '#fafafa';
const DARK_TEXT = '#18181b';

/** Relative luminance of `oklch(L C H)` (the business colour picker's form), via OKLab. */
function oklchLuminance(color: string): number | null {
  const m = color
    .trim()
    .match(/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*(?:\/[^)]*)?\)$/i);
  if (!m) return null;
  const L = Number(m[1]) / (m[2] ? 100 : 1);
  const C = Number(m[3]);
  const h = (Number(m[4]) * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const r = clamp(4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s);
  const g = clamp(-1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s);
  const bl = clamp(-0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s);
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}

/** Relative luminance (WCAG) of `#rgb` / `#rrggbb` / `oklch(…)`; null for other forms. */
function luminance(color: string): number | null {
  if (/^\s*oklch\(/i.test(color)) return oklchLuminance(color);
  const hex = color.trim().replace(/^#/, '');
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The text colour for buttons on the tenant's brand colour (a11y, FRONTEND_TICKET_OFFLINE_20):
 * light text when it reaches 4.5:1, else dark. Null when the colour can't be read (the theme's
 * own text colour stays).
 */
export function textOn(color: string): string | null {
  const bg = luminance(color);
  if (bg === null) return null;
  const light = ((luminance(LIGHT_TEXT) ?? 1) + 0.05) / (bg + 0.05);
  return light >= 4.5 ? LIGHT_TEXT : DARK_TEXT;
}

const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/**
 * The brand colour for buttons plus the text to put on it. A mid-tone colour (the picker's
 * red, oklch(0.6 0.18 15)) reads at 4.1–4.2:1 with either white or black text, so for an
 * oklch colour the lightness is lowered a step at a time, same hue, until white text reaches
 * 4.5:1 (axe on Day end, 2026-12-09). Null when the colour's form isn't understood.
 */
export function brandPair(color: string): { primary: string; text: string } | null {
  const bg = luminance(color);
  if (bg === null) return null;
  const light = luminance(LIGHT_TEXT) ?? 1;
  const dark = luminance(DARK_TEXT) ?? 0;
  if (ratio(light, bg) >= 4.5) return { primary: color, text: LIGHT_TEXT };
  if (ratio(dark, bg) >= 4.5) return { primary: color, text: DARK_TEXT };
  const m = color.trim().match(/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*\)$/i);
  if (!m)
    return { primary: color, text: ratio(light, bg) >= ratio(dark, bg) ? LIGHT_TEXT : DARK_TEXT };
  let L = Number(m[1]) / (m[2] ? 100 : 1);
  for (let i = 0; i < 40 && L > 0.05; i++) {
    L = Math.round((L - 0.01) * 100) / 100;
    const next = `oklch(${L} ${m[3]} ${m[4]})`;
    if (ratio(light, luminance(next) ?? 0) >= 4.5) return { primary: next, text: LIGHT_TEXT };
  }
  return { primary: color, text: LIGHT_TEXT };
}
