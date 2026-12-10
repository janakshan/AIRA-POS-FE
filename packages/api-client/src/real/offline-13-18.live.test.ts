import type { UploadRecord } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../client';
import { isApiError } from '../errors';
import { createRealApi } from './index';

/**
 * The backend's OFFLINE-13 to 18 (pos_backend a988368) against a LOCAL backend, through the real
 * adapter. Run after `sync.live.test.ts` (it pairs the till "QA Offline Till Main", code 92):
 *
 *   RBP_LIVE_API=http://localhost:3000 pnpm --filter @rbp/api-client exec vitest run src/real/offline-13-18.live.test.ts
 *
 * Writes to the local database: two customers, switches that till's offline setting off and on,
 * one wrong PIN try on the device (reset by the right one). Refuses any host but localhost and
 * any tenant but the local seed tenant.
 */
const env =
  (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const BASE = env.RBP_LIVE_API ?? '';
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(BASE);
const EMAIL = env.RBP_LIVE_EMAIL ?? 'owner@pilot.demo';
const PASSWORD = env.RBP_LIVE_PASSWORD ?? 'demo1234';
const TENANT = 'ten_01PILOT';
const LOCATION = 'loc_MAIN';
const MANAGER_PIN = '2222';
const DEVICE_NAME = 'QA Offline Till Main';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function ulid(at = Date.now()): string {
  let time = '';
  for (let t = at, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = CROCKFORD[t % 32] + time;
  let rand = '';
  for (let i = 0; i < 16; i++) rand += CROCKFORD[Math.floor(Math.random() * 32)];
  return time + rand;
}

const customerRecord = (createdAt: string): UploadRecord => {
  const id = `cus_${ulid(new Date(createdAt).getTime())}`;
  return {
    kind: 'customer',
    id,
    createdAt,
    actor: { employeeId: null, name: 'QA' },
    hash: id,
    data: {
      customer: {
        id,
        name: `QA offline ${id.slice(-6)}`,
        type: 'INDIVIDUAL',
        phones: [{ number: `+9477${String(Date.now()).slice(-7)}`, primary: true }],
      } as never,
    },
  };
};

describe.skipIf(!LOCAL)('offline backend OFFLINE-13 to 18 on the local backend', () => {
  it('does what the handoff says', { timeout: 120_000 }, async () => {
    const session = {
      accessToken: null as string | null,
      locationId: LOCATION,
      deviceId: null as string | null,
    };
    const client = createApiClient({ baseUrl: BASE, getContext: () => ({ ...session }) });
    const api = createRealApi(client);
    session.accessToken = (await api.auth.login({ email: EMAIL, password: PASSWORD })).accessToken;
    const me = await api.identity.me();
    expect(me.tenant.id, 'only the local seed tenant').toBe(TENANT);
    const device = (await api.settings.devices.list()).find((d) => d.name === DEVICE_NAME);
    expect(device, 'run sync.live.test.ts first').toBeTruthy();
    session.deviceId = device!.id;
    const deviceBody = {
      name: DEVICE_NAME,
      type: 'POS_TERMINAL',
      locationId: LOCATION,
      isActive: true,
    };
    const upload = (records: UploadRecord[]) =>
      api.sync.upload({
        deviceId: device!.id,
        deviceTime: new Date().toISOString(),
        appVersion: 'live-13-18',
        schemaVersion: 1,
        records,
      });

    // ── OFFLINE-17: an offline till needs a till code (422 fieldErrors.tillCode) ──
    const noCode = await api.settings.devices
      .update(device!.id, { ...deviceBody, tillCode: null, offlineTill: true } as never)
      .catch((e: unknown) => e);
    expect(isApiError(noCode) && noCode.status).toBe(422);
    expect(isApiError(noCode) && noCode.details?.fieldErrors).toHaveProperty('tillCode');

    // ── OFFLINE-15: last numbers and the till's shifts in the feed; the snapshot ETag ──
    const first = await api.sync.snapshot();
    expect(first?.etag, 'the snapshot has an ETag').toMatch(/^"sync/);
    const again = await api.sync.snapshot(undefined, first!.etag!);
    expect(again, 'same ETag → 304 → null').toBeNull();
    const feed = await api.sync.changes('0').catch((e: unknown) => e);
    // A cursor of 0 may be too old (410): then use the snapshot's own cursor.
    const changes = isApiError(feed) ? await api.sync.changes(first!.cursor) : feed;
    expect(changes).toHaveProperty('lastNumbers');
    expect((changes as { lastNumbers: Record<string, number> }).lastNumbers.ORDER).toBeGreaterThan(
      0,
    );
    const beat = await api.sync.heartbeat({
      deviceId: device!.id,
      pendingRecords: 0,
      oldestPendingAt: null,
      appVersion: 'live-13-18',
      catalogVersion: null,
      offlineReady: true,
      readyChecks: { fresh: true },
      staffWithoutPinCheck: 0,
    });
    expect(beat.lastNumbers?.ORDER).toBeGreaterThan(0);

    // ── OFFLINE-16: the drawer opening uploaded by sync.live.test.ts is an OFFLINE row ──
    const drawer = await client.get<
      { items?: Record<string, unknown>[] } | Record<string, unknown>[]
    >('/api/v1/pos-config/drawer-events', { query: { pageSize: 20 } });
    const rows = Array.isArray(drawer) ? drawer : (drawer.items ?? []);
    expect(rows.some((r) => r.origin === 'OFFLINE' && !!r.syncedAt)).toBe(true);

    // ── OFFLINE-14: offlinePinReady on staff, the PIN entered once ──
    const staff = await client.get<{ items: { id: string; offlinePinReady?: unknown }[] }>(
      '/api/v1/staff/employees',
      { query: { pageSize: 100 } },
    );
    expect(staff.items.every((e) => typeof e.offlinePinReady === 'boolean')).toBe(true);
    const mapped = await api.staff.employees.list();
    expect(mapped.length).toBeGreaterThan(0);
    expect(mapped.every((e) => typeof e.offlinePinReady === 'boolean')).toBe(true);
    const manager = await api.identity.verifyEmployee({
      pin: MANAGER_PIN,
      action: 'pos.invoice.void',
    } as never);
    const wrong = await api.identity
      .makeOfflinePinReady({ employeeId: manager.employee.id, pin: '0000' })
      .catch((e: unknown) => e);
    expect(isApiError(wrong) && wrong.status).toBe(422);
    expect(isApiError(wrong) && wrong.code).toBe('INVALID_PIN');
    await expect(
      api.identity.makeOfflinePinReady({ employeeId: manager.employee.id, pin: MANAGER_PIN }),
    ).resolves.toMatchObject({ employeeId: manager.employee.id, offlinePinReady: true });

    // ── OFFLINE-18: a reference to a server id that doesn't exist is refused for good ──
    const payId = `cpay_${ulid()}`;
    const ghost = await upload([
      {
        kind: 'customerPayment',
        id: payId,
        createdAt: new Date().toISOString(),
        actor: { employeeId: null, name: 'QA' },
        hash: payId,
        data: {
          customerId: 'cus_NOTEXIST',
          paymentId: payId,
          number: `PAY-MAIN-92-${String(Date.now()).slice(-6)}`,
          method: 'CARD',
          amount: 100,
          occurredAt: new Date().toISOString(),
          shiftId: null,
        },
      },
    ]);
    expect(ghost.results[0]).toMatchObject({
      result: 'REJECTED',
      error: { code: 'CUSTOMER_NOT_FOUND', retry: false },
    });

    // ── OFFLINE-13: switched off: made before is saved, after is refused one by one ──
    const before = customerRecord(new Date(Date.now() - 60_000).toISOString());
    await api.settings.devices.update(device!.id, {
      ...deviceBody,
      tillCode: '92',
      offlineTill: false,
    } as never);
    try {
      await sleep(1500);
      const after = customerRecord(new Date(Date.now() - 300).toISOString());
      const res = await upload([before, after]);
      // Saved, not refused (flagged BEFORE_PAIRING when another live test just paired the till).
      expect(['CREATED', 'NEEDS_ATTENTION']).toContain(
        res.results.find((r) => r.id === before.id)?.result,
      );
      expect(res.results.find((r) => r.id === after.id)).toMatchObject({
        result: 'REJECTED',
        error: { code: 'OFFLINE_NOT_ALLOWED', retry: false },
      });
      const off = await api.sync.heartbeat({
        deviceId: device!.id,
        pendingRecords: 0,
        oldestPendingAt: null,
        appVersion: 'live-13-18',
        catalogVersion: null,
        offlineReady: false,
      });
      expect(off.offlineTill).toBe(false);
      const copy = await api.sync.snapshot().catch((e: unknown) => e);
      expect(isApiError(copy) && copy.status).toBe(403);
    } finally {
      await api.settings.devices.update(device!.id, {
        ...deviceBody,
        tillCode: '92',
        offlineTill: true,
      } as never);
    }
  });
});
