import { describe, expect, it } from 'vitest';
import { paginateTiles } from './paged-tile-grid';

const section = (s: string) => ({ key: s, label: s });
const shape = (pages: ReturnType<typeof paginateTiles<string>>) =>
  pages.map((rows) =>
    rows.map((r) =>
      r.kind === 'header'
        ? `#${r.section.key}${r.continued ? '…' : ''}`
        : r.items.map((i) => i.item).join(''),
    ),
  );

describe('paginateTiles', () => {
  it('cuts plain items into pages of whole rows', () => {
    expect(shape(paginateTiles([...'abcdefg'], 3, 2))).toEqual([['abc', 'def'], ['g']]);
  });

  it('starts each group on a new row under its header', () => {
    const items = ['a1', 'a2', 'b1', 'b2', 'b3', 'b4'];
    const pages = paginateTiles(items, 3, 6, (i) => section(i[0]!));
    expect(shape(pages)).toEqual([['#a', 'a1a2', '#b', 'b1b2b3', 'b4']]);
  });

  it('repeats the header on the next page and never ends a page on a header', () => {
    const items = ['a1', 'a2', 'a3', 'a4', 'b1'];
    const pages = paginateTiles(items, 2, 2, (i) => section(i[0]!));
    expect(shape(pages)).toEqual([
      ['#a', 'a1a2', 'a3a4'],
      ['#b', 'b1'],
    ]);
    const longer = paginateTiles(['a1', 'a2', 'a3', 'a4', 'a5'], 2, 2, (i) => section(i[0]!));
    expect(shape(longer)).toEqual([
      ['#a', 'a1a2', 'a3a4'],
      ['#a…', 'a5'],
    ]);
  });

  it('returns one empty page for no items', () => {
    expect(paginateTiles([], 3, 6)).toEqual([[]]);
  });
});
