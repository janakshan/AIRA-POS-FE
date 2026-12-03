import { createAdminApi, createApiClient } from '@rbp/api-client';
import { env } from '@/lib/env';
import { useAdminKey } from '../lib/admin-key';

/**
 * Its own client: no user token, no refresh, no location/device headers. MSW answers the same
 * paths in mock mode; in real mode the /api proxy forwards `X-Admin-Key` unchanged.
 */
const client = createApiClient({
  baseUrl: env.apiBaseUrl,
  getContext: () => ({}),
  // A refused key sends the operator back to the key gate.
  onUnauthenticated: () => useAdminKey.getState().lock(),
});

export const adminApi = createAdminApi(client, () => useAdminKey.getState().key);

/** Check a typed key before keeping it: the list call succeeds only with a valid one. */
export const verifyAdminKey = (key: string) => createAdminApi(client, () => key).listTenants();
