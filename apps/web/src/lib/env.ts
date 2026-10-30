export type ApiMode = 'mock' | 'real';

const mode: ApiMode = import.meta.env.VITE_API_MODE === 'real' ? 'real' : 'mock';

/** VITE_RELEASE as a whole number ≥ 1, or null (unset/invalid) for every screen. */
function parseRelease(raw: string | undefined): number | null {
  const n = Number(raw);
  return raw && Number.isInteger(n) && n >= 1 ? n : null;
}

export const env = {
  apiMode: mode,
  isMock: mode === 'mock',
  apiBaseUrl: import.meta.env.VITE_API_BASE_URL ?? '',
  /** Dev tools panel (tenant/location/role switcher) — mock mode only. */
  devtoolsEnabled: mode === 'mock' && import.meta.env.VITE_ENABLE_DEVTOOLS !== 'false',
  /** Go-live release; screens with a later `release` in nav-config are left out. null = all. */
  release: parseRelease(import.meta.env.VITE_RELEASE),
} as const;
