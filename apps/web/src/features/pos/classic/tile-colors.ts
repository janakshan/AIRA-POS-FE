import type { TileShade } from '@rbp/types';

/**
 * Tile colours per Quick Pad tile shade (A-315). Light and Medium tint the card with the category
 * colour (share in %) and keep the normal text colour; Dark fills the tile with the category colour
 * itself, bright as on the old POS, and its text turns near-black or white, whichever reads on that
 * colour (`readableOn`). In the bill it goes a touch deeper.
 */
export const tileColors = (shade: TileShade, color: string, inBill: boolean) => {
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
