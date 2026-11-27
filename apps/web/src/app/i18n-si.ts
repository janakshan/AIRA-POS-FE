/**
 * Sinhala strings, loaded on demand (i18n.ts lazy backend) so English-only sessions never download
 * them. One chunk for the whole language; guide.json is excluded — the guide route loads its own.
 */
const files = import.meta.glob<Record<string, unknown>>(
  ['../locales/si/*.json', '!**/guide.json'],
  {
    eager: true,
    import: 'default',
  },
);

/** namespace → resources, e.g. { pos: {...}, common: {...} } */
export default Object.fromEntries(
  Object.entries(files).map(([path, resources]) => [path.replace(/^.*\/|\.json$/g, ''), resources]),
);
