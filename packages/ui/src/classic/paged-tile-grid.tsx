import { ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import * as React from 'react';
import { cn } from '@rbp/utils';

export interface TileSection {
  key: string;
  label: React.ReactNode;
  /** Accent for the header strip (e.g. the subcategory colour). */
  color?: string;
}

export interface PagedTileGridProps<T> {
  items: T[];
  /** Tiles per page (the old screens: 18 = 3×6). Pages are cut by rows of `columns` tiles. */
  pageSize: number;
  columns: number;
  renderItem: (item: T, index: number) => React.ReactNode;
  getKey: (item: T) => string;
  /**
   * Group of each item. A slim full-width header starts each group (and repeats, marked as
   * continued, at the top of a page), and a group always starts on a new row.
   */
  sectionOf?: (item: T) => TileSection | null;
  previousLabel: string;
  nextLabel: string;
  /** Shown when there is nothing to page (e.g. "No items in this category"). */
  empty?: React.ReactNode;
  /** Page resets when this changes (e.g. the open category). */
  resetKey?: string;
  className?: string;
}

type Row<T> =
  | { kind: 'header'; section: TileSection; continued?: boolean }
  | { kind: 'tiles'; section: TileSection | null; items: { item: T; index: number }[] };

/** Lay items out in rows (headers + tile rows), then cut pages of at most `rowsPerPage` tile rows. */
export function paginateTiles<T>(
  items: T[],
  columns: number,
  rowsPerPage: number,
  sectionOf?: (item: T) => TileSection | null,
): Row<T>[][] {
  const rows: Row<T>[] = [];
  let current: Extract<Row<T>, { kind: 'tiles' }> | null = null;
  let lastKey: string | undefined;
  items.forEach((item, index) => {
    const section = sectionOf?.(item) ?? null;
    if (section && section.key !== lastKey) {
      rows.push({ kind: 'header', section });
      lastKey = section.key;
      current = null;
    }
    if (!current || current.items.length >= columns) {
      current = { kind: 'tiles', section, items: [] };
      rows.push(current);
    }
    current.items.push({ item, index });
  });

  const pages: Row<T>[][] = [];
  let page: Row<T>[] = [];
  let tileRows = 0;
  const flush = () => {
    if (page.length) pages.push(page);
    page = [];
    tileRows = 0;
  };
  for (const row of rows) {
    if (row.kind === 'header') {
      // Never leave a header alone at the bottom of a page.
      if (tileRows >= rowsPerPage) flush();
      page.push(row);
      continue;
    }
    if (tileRows >= rowsPerPage) {
      flush();
      if (row.section) page.push({ kind: 'header', section: row.section, continued: true });
    }
    page.push(row);
    tileRows += 1;
  }
  flush();
  return pages.length ? pages : [[]];
}

/**
 * Fixed tile grid paged with tall arrow strips at both sides, like the old item and basket
 * screens: tiles never move under the cashier's finger the way a scrolling list does, and they
 * keep the same size on every page.
 */
export function PagedTileGrid<T>({
  items,
  pageSize,
  columns,
  renderItem,
  getKey,
  sectionOf,
  previousLabel,
  nextLabel,
  empty,
  resetKey,
  className,
}: PagedTileGridProps<T>) {
  const [page, setPage] = React.useState(0);
  // Which way the last page turn went, so the new page slides in from that side.
  const [direction, setDirection] = React.useState<'next' | 'prev' | null>(null);
  const turn = (to: number) => {
    setDirection(to > page ? 'next' : 'prev');
    setPage(to);
  };
  const [lastReset, setLastReset] = React.useState(resetKey);
  if (resetKey !== lastReset) {
    setLastReset(resetKey);
    setPage(0);
    setDirection(null);
  }
  const rowsPerPage = Math.max(1, Math.ceil(pageSize / columns));
  const pages = React.useMemo(
    () => paginateTiles(items, columns, rowsPerPage, sectionOf),
    [items, columns, rowsPerPage, sectionOf],
  );
  const current = Math.min(page, pages.length - 1);
  const rows = pages[current] ?? [];
  const tileRows = rows.filter((r) => r.kind === 'tiles').length;
  // Headers take their own height; tile rows (plus empty fillers) share the rest equally.
  const template = [
    ...rows.map((r) => (r.kind === 'header' ? 'auto' : 'minmax(0, 1fr)')),
    ...Array.from({ length: rowsPerPage - tileRows }, () => 'minmax(0, 1fr)'),
  ].join(' ');
  const strip =
    'flex h-8 w-full shrink-0 items-center justify-center rounded-md bg-classic-column text-foreground focus-ring active:brightness-90 disabled:opacity-30 [&_svg]:size-6';

  // Page up above the tiles, page down below them.
  return (
    <div className={cn('flex min-h-0 flex-col gap-1.5', className)}>
      <button
        type="button"
        className={strip}
        aria-label={previousLabel}
        disabled={current === 0}
        onClick={() => turn(current - 1)}
      >
        <ChevronUpIcon aria-hidden />
      </button>
      {items.length === 0 && empty ? (
        <div className="flex min-h-0 flex-1 items-center justify-center motion-safe:animate-in motion-safe:duration-300 motion-safe:fade-in">
          {empty}
        </div>
      ) : (
        <ul
          // A new page (or filter) remounts the list so it can slide in.
          key={`${resetKey ?? ''}:${current}`}
          className={cn(
            'grid min-h-0 flex-1 gap-1.5 rounded-md bg-muted/40 p-1',
            direction &&
              'motion-safe:animate-in motion-safe:duration-200 motion-safe:ease-out motion-safe:fade-in',
            direction === 'next' && 'motion-safe:slide-in-from-bottom-6',
            direction === 'prev' && 'motion-safe:slide-in-from-top-6',
          )}
          style={{
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            gridTemplateRows: template,
          }}
        >
          {rows.map((row) =>
            row.kind === 'header' ? (
              <li
                key={`h:${row.section.key}`}
                className="col-span-full flex items-center gap-1.5 border-b px-0.5 pt-1 pb-0.5 text-xs font-bold tracking-wide text-muted-foreground uppercase"
              >
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: row.section.color }}
                />
                {row.section.label}
                {row.continued && <span aria-hidden>…</span>}
              </li>
            ) : (
              row.items.map(({ item, index }) => (
                <li key={getKey(item)} className="min-h-0">
                  {renderItem(item, index)}
                </li>
              ))
            ),
          )}
        </ul>
      )}
      <button
        type="button"
        className={strip}
        aria-label={nextLabel}
        disabled={current >= pages.length - 1}
        onClick={() => turn(current + 1)}
      >
        <ChevronDownIcon aria-hidden />
      </button>
    </div>
  );
}
