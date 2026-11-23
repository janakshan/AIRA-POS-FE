import { afterEach, describe, expect, it } from 'vitest';
import { api } from '@/lib/api';
import { mockTokens } from '@/mocks/context';
import { db } from '@/mocks/db';
import { useSessionStore } from '@/stores/session-store';

const LIFETIME = mockTokens.lifetimeMs;

/** Signs in with an access token that has already expired. */
async function signInExpired(email: string) {
  mockTokens.lifetimeMs = 0;
  const { accessToken } = await api.auth.login({ email, password: 'demo1234' });
  mockTokens.lifetimeMs = LIFETIME;
  useSessionStore.getState().signIn(accessToken);
  return accessToken;
}

afterEach(() => {
  mockTokens.lifetimeMs = LIFETIME;
});

describe('mock auth: P1-02 §5.2 refresh', () => {
  it('login says when the access token expires', async () => {
    const res = await api.auth.login({ email: 'cashier@pilot.demo', password: 'demo1234' });
    expect(Date.parse(res.accessTokenExpiresAt!)).toBeGreaterThan(Date.now());
  });

  it('an expired access token is refreshed silently and the request goes through', async () => {
    const expired = await signInExpired('cashier@pilot.demo');
    const me = await api.identity.me();
    expect(me.user.email).toBe('cashier@pilot.demo');
    const { accessToken } = useSessionStore.getState();
    expect(accessToken).not.toBeNull();
    expect(accessToken).not.toBe(expired);
  });

  it('signs out when the sign-in was deactivated meanwhile', async () => {
    await signInExpired('cashier@pilot.demo');
    db.update((d) => {
      for (const tu of d.tenantUsers) if (tu.userId === 'usr_03') tu.status = 'INACTIVE';
    });
    await expect(api.identity.me()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(useSessionStore.getState().accessToken).toBeNull();
  });
});
