import { createApiClient, createRbpApi, createRealApi, type RbpApi } from '@rbp/api-client';
import i18n from '@/app/i18n';
import { demoApiReady } from '@/lib/demo-ready';
import { env } from '@/lib/env';
import { useSessionStore } from '@/stores/session-store';

/**
 * Single API client for the app. In mock mode MSW intercepts these requests;
 * in real mode they go to the NestJS API. Components never know the difference.
 */
export const apiClient = createApiClient({
  baseUrl: env.apiBaseUrl,
  getContext: () => {
    const { accessToken, locationId, deviceId } = useSessionStore.getState();
    return {
      accessToken,
      locationId,
      deviceId,
      language: i18n.language,
      // A-379 build id, so the server's error journal knows which app version failed.
      appVersion: __APP_BUILD__,
    };
  },
  onUnauthenticated: () => useSessionStore.getState().signOut(),
  // Access tokens are short-lived; the refresh cookie gets a new one without signing out.
  refresh: async () => {
    const { accessToken } = await api.auth.refresh();
    useSessionStore.getState().setAccessToken(accessToken);
    return true;
  },
});

/** Demo tenant user (mock seed owner) whose session serves the demo modules. */
const DEMO_TENANT_USER = 'tu_01';
/** Demo-data token: the MSW handlers accept it; the real server never sees it. */
export const DEMO_TOKEN = `mock.${btoa(JSON.stringify({ tu: DEMO_TENANT_USER, iat: 0 }))}`;
/** Server location → demo-data location with the same role (seed ids differ). */
const DEMO_LOCATIONS: Record<string, string> = {
  loc_MAIN: 'loc_01MAIN',
  loc_BAKERY: 'loc_01BAKERY',
  loc_STORE: 'loc_01STORE',
};

/**
 * Real mode: the modules the server lacks call the built-in demo data instead, as the demo
 * owner at the matching demo location (mocks/demo-worker.ts serves these requests).
 */
export const demoClient = createApiClient({
  baseUrl: '',
  // The app renders before the demo worker is active (main.tsx); hold these until it is.
  fetchImpl: async (...args) => {
    await demoApiReady;
    return fetch(...args);
  },
  getContext: () => {
    const { locationId } = useSessionStore.getState();
    return {
      accessToken: DEMO_TOKEN,
      locationId: (locationId && DEMO_LOCATIONS[locationId]) ?? DEMO_LOCATIONS.loc_MAIN,
      language: i18n.language,
    };
  },
});

/** Real mode translates to the backend's paths and shapes (packages/api-client/src/real). */
export const api: RbpApi = env.isMock
  ? createRbpApi(apiClient)
  : createRealApi(apiClient, env.demoData ? createRbpApi(demoClient) : undefined);
