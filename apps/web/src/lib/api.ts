import { createApiClient, createRbpApi, createRealApi, type RbpApi } from '@rbp/api-client';
import i18n from '@/app/i18n';
import { env } from '@/lib/env';
import { safeLocalStorage } from '@/lib/storage';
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
  // An unanswered sale or payment keeps its Idempotency-Key across a reload (no duplicate sale).
  keyStore: safeLocalStorage,
  // Access tokens are short-lived; the refresh cookie gets a new one without signing out.
  refresh: async () => {
    const { accessToken } = await api.auth.refresh();
    useSessionStore.getState().setAccessToken(accessToken);
    return true;
  },
});

/** Real mode translates to the backend's paths and shapes (packages/api-client/src/real). */
export const api: RbpApi = env.isMock ? createRbpApi(apiClient) : createRealApi(apiClient);
