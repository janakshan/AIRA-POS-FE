import 'fake-indexeddb/auto';
import type { RbpApi } from '@rbp/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/stores/session-store';
import { isReady, NOT_READY, useOfflineStore } from './offline-store';
import { createOfflineRuntime } from './runtime';

// A signed-in till unless a test says otherwise.
beforeEach(() => useSessionStore.getState().setAccessToken('tok'));

describe('offline runtime sync', () => {
  // Found on the till 2026-12-09: the minute timer fired while working offline, and no sync ran
  // after going back online until a reload.
  it('syncs again after a sync was skipped while offline', async () => {
    // Every server call fails with "stop here", except the health probe.
    const fail = (): unknown =>
      new Proxy(() => Promise.reject(new Error('stop here')), { get: () => fail() });
    const online = new Proxy({} as RbpApi, {
      get: (_, key) => (key === 'system' ? { health: async () => ({}) } : fail()),
    });
    const runtime = createOfflineRuntime(online);
    useOfflineStore.getState().setEnabled(true);

    runtime.setManualOffline(true);
    await runtime.syncNow();
    runtime.setManualOffline(false);
    runtime.monitor.setManualOffline(false);
    await vi.waitFor(() => expect(runtime.monitor.getState().status).toBe('online'));

    await runtime.syncNow();
    // It ran (and stopped at the first server call) instead of returning the skipped sync.
    expect(useOfflineStore.getState().sync.lastError).toBe('stop here');
  });
});

describe('ready to sell offline (FRONTEND_TICKET_OFFLINE_16)', () => {
  it('a browser tab (not installed, storage not kept) can be ready', () => {
    const ready = { ...NOT_READY, paired: true, allowed: true, appVersion: true, fresh: true };
    expect(isReady({ ...ready, tillCode: true, pins: true })).toBe(true);
    expect(isReady({ ...ready, tillCode: true, pins: false })).toBe(false);
  });
});

describe('sync with a copy already on the till (FRONTEND_TICKET_OFFLINE_12, _15)', () => {
  it('takes the changes, not a snapshot, and heartbeats with this device and its last upload', async () => {
    const snapshot = vi.fn();
    const changes = vi.fn(async () => ({ cursor: '8', hasMore: false, changes: [] }));
    const heartbeat = vi.fn(async () => ({
      serverTime: new Date().toISOString(),
      offlineSelling: true,
      offlineTill: true,
      resnapshot: false,
      minAppVersion: null,
    }));
    const given: Record<string, unknown> = {
      system: { health: async () => ({}) },
      sync: { snapshot, changes, heartbeat },
      staff: { cashShifts: { current: async () => null } },
    };
    // Any other group: calls that never answer (not used by a sync).
    const other = (): unknown =>
      new Proxy(() => new Promise(() => undefined), { get: () => other() });
    const online = new Proxy({} as RbpApi, { get: (_, key) => given[key as string] ?? other() });
    const runtime = createOfflineRuntime(online);
    useOfflineStore.getState().setEnabled(true);
    useSessionStore.getState().setDevice('dev_till_7');
    await runtime.store.setMeta('generatedAt', new Date().toISOString());
    await runtime.store.setMeta('cursor', '7');
    await runtime.store.setMeta('lastPushAt', '2026-12-09T08:00:00.000Z');

    await runtime.syncNow();
    expect(snapshot).not.toHaveBeenCalled();
    expect(changes).toHaveBeenCalledWith('7', undefined);
    expect(heartbeat).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: 'dev_till_7',
        lastUploadAt: '2026-12-09T08:00:00.000Z',
        rejectedRecords: 0,
      }),
      // Paired before device keys: the signed-in session signs it.
      undefined,
    );
    // A second sync straight after doesn't heartbeat again (the server takes 4 a minute).
    await runtime.syncNow();
    expect(heartbeat).toHaveBeenCalledTimes(1);
    // Nor does a reload (a new runtime): the pace is kept per device in localStorage.
    await createOfflineRuntime(online).syncNow();
    expect(heartbeat).toHaveBeenCalledTimes(1);
  });
});

describe('the till open in two tabs (FRONTEND_TICKET_OFFLINE_05)', () => {
  it('the second tab says so, and leaves the upload to the first', async () => {
    // Another tab holds both locks: requests with ifAvailable get no lock.
    const request = vi.fn(
      async (_name: string, opts: unknown, work?: (lock: unknown) => Promise<unknown>) => {
        const fn = (typeof opts === 'function' ? opts : work) as (l: unknown) => Promise<unknown>;
        if (typeof opts === 'function') return new Promise(() => undefined); // waits for ever
        return fn(null);
      },
    );
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
    try {
      const upload = vi.fn();
      const given: Record<string, unknown> = {
        system: { health: async () => ({}) },
        sync: { upload, snapshot: vi.fn(), changes: vi.fn(), heartbeat: vi.fn() },
      };
      const other = (): unknown =>
        new Proxy(() => new Promise(() => undefined), { get: () => other() });
      const online = new Proxy({} as RbpApi, { get: (_, key) => given[key as string] ?? other() });
      const runtime = createOfflineRuntime(online);
      useOfflineStore.getState().setEnabled(true);
      runtime.start();
      expect(useOfflineStore.getState().sync.otherTab).toBe(true);
      await runtime.syncNow();
      expect(upload).not.toHaveBeenCalled();
      expect(given.sync).toMatchObject({ changes: expect.any(Function) });
      expect((given.sync as { changes: ReturnType<typeof vi.fn> }).changes).not.toHaveBeenCalled();
      runtime.stop();
    } finally {
      Reflect.deleteProperty(navigator, 'locks');
    }
  });
});

describe('a till that stops being an offline till (FRONTEND_TICKET_OFFLINE_07)', () => {
  const me = (offlineTill: boolean) =>
    ({
      tenant: { id: 'ten_1', offlineSelling: true },
      currentLocation: { id: 'loc_1' },
      device: { id: 'dev_1', offlineTill, tillCode: '01' },
    }) as unknown as Parameters<ReturnType<typeof createOfflineRuntime>['updateFromMe']>[0];
  const online = new Proxy({} as RbpApi, {
    get: () => new Proxy(() => new Promise(() => undefined), { get: () => () => undefined }),
  });

  it('clears its copy (customers’ names and phones) when nothing waits to upload', async () => {
    const runtime = createOfflineRuntime(online);
    await runtime.store.setMeta('owner', { tenantId: 'ten_1', locationId: 'loc_1' });
    await runtime.store.putRows('customer', [{ id: 'cus_1', name: 'Kamala' } as never]);
    await runtime.updateFromMe(me(false));
    expect(useOfflineStore.getState().enabled).toBe(false);
    expect(await runtime.store.rows('customer')).toEqual([]);
  });

  it('keeps everything while items still wait to upload', async () => {
    const runtime = createOfflineRuntime(online);
    await runtime.store.clearAll();
    await runtime.store.setMeta('owner', { tenantId: 'ten_1', locationId: 'loc_1' });
    await runtime.store.putRows('customer', [{ id: 'cus_1', name: 'Kamala' } as never]);
    await runtime.store.putOutbox({
      id: 'cus_1',
      kind: 'customer',
      record: { kind: 'customer', id: 'cus_1', createdAt: new Date().toISOString() } as never,
      status: 'pending',
      attempts: 0,
      appVersion: 't',
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
    });
    await runtime.updateFromMe(me(false));
    expect((await runtime.store.rows('customer')).map((c) => c.id)).toEqual(['cus_1']);
    expect(await runtime.store.outbox()).toHaveLength(1);
    runtime.stop();
    useOfflineStore.getState().setDraining(false);
    await runtime.store.clearAll();
  });

  it('after a switch-off, uploads what waits, never pulls, then clears the copy (OFFLINE-13)', async () => {
    const upload = vi.fn(async (body: { records: { id: string }[] }) => ({
      serverTime: new Date().toISOString(),
      results: body.records.map((r) => ({ id: r.id, result: 'CREATED' as const })),
    }));
    const heartbeat = vi.fn(async () => ({
      serverTime: new Date().toISOString(),
      offlineSelling: true,
      offlineTill: false,
      resnapshot: true,
      minAppVersion: null,
    }));
    const snapshot = vi.fn();
    const changes = vi.fn();
    const given: Record<string, unknown> = {
      system: { health: async () => ({}) },
      sync: { upload, heartbeat, snapshot, changes },
    };
    const other = (): unknown =>
      new Proxy(() => new Promise(() => undefined), { get: () => other() });
    const draining = new Proxy({} as RbpApi, {
      get: (_, key) => given[key as string] ?? other(),
    });
    const runtime = createOfflineRuntime(draining);
    useSessionStore.getState().setDevice('dev_drain');
    await runtime.store.clearAll();
    useOfflineStore.getState().setEnabled(true);
    await runtime.store.setMeta('owner', { tenantId: 'ten_1', locationId: 'loc_1' });
    await runtime.store.putRows('customer', [{ id: 'cus_1', name: 'Kamala' } as never]);
    await runtime.store.putOutbox({
      id: 'cus_1',
      kind: 'customer',
      record: { kind: 'customer', id: 'cus_1', createdAt: new Date().toISOString() } as never,
      status: 'pending',
      attempts: 0,
      appVersion: 't',
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
    });

    await runtime.updateFromMe(me(false));
    // Selling offline stops at once; the upload goes on.
    expect(useOfflineStore.getState().enabled).toBe(false);
    await runtime.syncNow();

    expect(upload).toHaveBeenCalledTimes(1);
    expect(heartbeat).toHaveBeenCalled();
    // The server refuses the copy to a switched-off till: none asked for, not even on resnapshot.
    expect(snapshot).not.toHaveBeenCalled();
    expect(changes).not.toHaveBeenCalled();
    // Nothing waits any more: done, and the copy is gone.
    expect(await runtime.store.outbox()).toEqual([]);
    expect(await runtime.store.rows('customer')).toEqual([]);
    expect(useOfflineStore.getState().draining).toBe(false);
  });
});

describe('a till nobody is signed in on (OFFLINE-10)', () => {
  const pendingCustomer = (id: string) => ({
    id,
    kind: 'customer' as const,
    record: { kind: 'customer', id, createdAt: new Date().toISOString() } as never,
    status: 'pending' as const,
    attempts: 0,
    appVersion: 't',
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
  });

  function server() {
    const upload = vi.fn(async (body: { records: { id: string }[] }, _auth?: unknown) => ({
      serverTime: new Date().toISOString(),
      results: body.records.map((r) => ({ id: r.id, result: 'CREATED' as const })),
    }));
    const heartbeat = vi.fn(async (_body: unknown, _auth?: unknown) => ({
      serverTime: new Date().toISOString(),
      offlineSelling: true,
      offlineTill: true,
      resnapshot: false,
      minAppVersion: null,
    }));
    const snapshot = vi.fn();
    const changes = vi.fn();
    const given: Record<string, unknown> = {
      system: { health: async () => ({}) },
      sync: { upload, heartbeat, snapshot, changes },
    };
    const other = (): unknown =>
      new Proxy(() => new Promise(() => undefined), { get: () => other() });
    const online = new Proxy({} as RbpApi, { get: (_, key) => given[key as string] ?? other() });
    return { online, upload, heartbeat, snapshot, changes };
  }

  it('uploads and heartbeats with the device key, and leaves the copy alone', async () => {
    const { online, upload, heartbeat, snapshot, changes } = server();
    const runtime = createOfflineRuntime(online);
    useSessionStore.getState().signOut();
    useSessionStore.getState().setDevice('dev_key');
    await runtime.store.clearAll();
    useOfflineStore.getState().setEnabled(true);
    await runtime.store.setMeta('deviceKey', { deviceId: 'dev_key', key: 'dev_key.secret' });
    await runtime.store.putOutbox(pendingCustomer('cus_k1'));

    await runtime.syncNow();
    expect(upload).toHaveBeenCalledWith(expect.anything(), { deviceKey: 'dev_key.secret' });
    expect(heartbeat).toHaveBeenCalledWith(expect.anything(), { deviceKey: 'dev_key.secret' });
    // The copy's reads need a signed-in user.
    expect(snapshot).not.toHaveBeenCalled();
    expect(changes).not.toHaveBeenCalled();
    expect(await runtime.store.outbox()).toEqual([]);
    await runtime.store.clearAll();
  });

  it('sends nothing without a key (a 401 would only sign out again)', async () => {
    const { online, upload, heartbeat } = server();
    const runtime = createOfflineRuntime(online);
    useSessionStore.getState().signOut();
    useSessionStore.getState().setDevice('dev_nokey');
    await runtime.store.clearAll();
    useOfflineStore.getState().setEnabled(true);
    // A key from another device of this browser is not this till's.
    await runtime.store.setMeta('deviceKey', { deviceId: 'dev_other', key: 'dev_other.secret' });
    await runtime.store.putOutbox(pendingCustomer('cus_k2'));

    await runtime.syncNow();
    expect(upload).not.toHaveBeenCalled();
    expect(heartbeat).not.toHaveBeenCalled();
    expect(await runtime.store.outbox()).toHaveLength(1);
    await runtime.store.clearAll();
  });
});
