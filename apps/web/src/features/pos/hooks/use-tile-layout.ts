import { type RefObject, useEffect, useState } from 'react';

export interface TileLayout {
  columns: number;
  rows: number;
}

/** Narrowest tile where a two-line name ("Chicken Rice & Curry") and a price still fit uncut. */
const MIN_TILE_WIDTH = 132;
/** Row height that fits a two-line name, a stock note and the price row without overlap. */
const ROW_PITCH = 94;
const GAP = 6;
/** With a chosen items-per-row count, tiles may get this narrow before the count is reduced. */
const MIN_FIXED_TILE_WIDTH = 96;
/** The page-up / page-down strips above and below the grid, their gaps and the grid's padding. */
const ARROWS_HEIGHT = 2 * 32 + 2 * GAP + 8;
/** The grid's own padding (PagedTileGrid). */
const GRID_PADDING = 8;

/**
 * How many tile columns and rows fit in `ref`: as many as the screen allows, never fewer than
 * `min` (the old 3×6). Only changes when the area is resized, so tiles stay put while selling.
 * `columns` (Quick Pad "Items per row", A-316) fixes the columns instead, as long as each tile
 * stays at least MIN_FIXED_TILE_WIDTH wide; rows still fit the height.
 */
export function useTileLayout(
  ref: RefObject<HTMLElement | null>,
  min: TileLayout = { columns: 3, rows: 6 },
  max: TileLayout = { columns: 6, rows: 9 },
  columns: number | null = null,
): TileLayout {
  const [layout, setLayout] = useState(min);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = (size: number, pitch: number, lo: number, hi: number) =>
      Math.min(hi, Math.max(lo, Math.floor((size + GAP) / (pitch + GAP))));
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (!width || !height) return;
      const next = {
        columns: columns
          ? fit(width - GRID_PADDING, MIN_FIXED_TILE_WIDTH, 1, columns)
          : fit(width - GRID_PADDING, MIN_TILE_WIDTH, min.columns, max.columns),
        rows: fit(height - ARROWS_HEIGHT, ROW_PITCH, min.rows, max.rows),
      };
      setLayout((prev) => (prev.columns === next.columns && prev.rows === next.rows ? prev : next));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, min.columns, min.rows, max.columns, max.rows, columns]);

  return layout;
}
