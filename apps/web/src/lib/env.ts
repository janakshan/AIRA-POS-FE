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
  /**
   * Go-live release; screens with a later `release` in nav-config are left out. null = all.
   * The real backend serves release 1 today, so real mode defaults to it.
   */
  /**
   * Platform admin (/admin) data source: the same as the app. Real mode: the server (list +
   * create today, the rest Needs API); mock mode: MSW. Demo data in real mode was removed
   * 2026-12-03 (docs/MOCK_MODE_PLAN.md).
   */
  adminApi: mode,
  /**
   * Real mode: list the test-server logins on the login page (features/auth/test-logins.ts).
   * Off unless VITE_SHOW_TEST_LOGINS=true — the passwords ship in the bundle, so never in production.
   */
  showTestLogins: mode === 'real' && import.meta.env.VITE_SHOW_TEST_LOGINS === 'true',
  release: parseRelease(import.meta.env.VITE_RELEASE) ?? (mode === 'real' ? 1 : null),
} as const;
