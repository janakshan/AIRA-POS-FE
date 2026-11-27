export type ApiMode = 'mock' | 'real';

const mode: ApiMode = import.meta.env.VITE_API_MODE === 'real' ? 'real' : 'mock';

/** VITE_RELEASE as a whole number ≥ 1, or null (unset/invalid) for every screen. */
function parseRelease(raw: string | undefined): number | null {
  const n = Number(raw);
  return raw && Number.isInteger(n) && n >= 1 ? n : null;
}

const demoData = mode === 'real' && import.meta.env.VITE_DEMO_DATA !== 'false';

export const env = {
  apiMode: mode,
  isMock: mode === 'mock',
  apiBaseUrl: import.meta.env.VITE_API_BASE_URL ?? '',
  /** Dev tools panel (tenant/location/role switcher) — mock mode only. */
  devtoolsEnabled: mode === 'mock' && import.meta.env.VITE_ENABLE_DEVTOOLS !== 'false',
  /**
   * Go-live release; screens with a later `release` in nav-config are left out. null = all.
   * The real backend serves release 1 today, so real mode defaults to it.
   */
  /**
   * Real API: modules the server lacks run on the built-in demo data (MSW answers only requests
   * carrying a demo token; everything else goes to the server). VITE_DEMO_DATA=false turns it off.
   */
  demoData,
  /**
   * Platform admin (/admin) data source. `mock` (default): MSW serves every admin endpoint, in
   * real mode too (through the demo worker), so the whole console works before the backend has
   * it. `real` (VITE_ADMIN_API=real): the server — list + create today, the rest Needs API.
   * Real mode without demo data has no worker, so admin is real there.
   */
  adminApi: (mode === 'mock'
    ? 'mock'
    : demoData && import.meta.env.VITE_ADMIN_API !== 'real'
      ? 'mock'
      : 'real') as ApiMode,
  /**
   * Real mode: list the test-server logins on the login page (features/auth/test-logins.ts).
   * Off unless VITE_SHOW_TEST_LOGINS=true — the passwords ship in the bundle, so never in production.
   */
  showTestLogins: mode === 'real' && import.meta.env.VITE_SHOW_TEST_LOGINS === 'true',
  release: parseRelease(import.meta.env.VITE_RELEASE) ?? (mode === 'real' ? 1 : null),
} as const;
