import {
  type ApiError,
  applySnapshot,
  createMemoryStore,
  createOfflineTill,
  pushOutbox,
} from '@rbp/api-client';
import { describe, expect, it } from 'vitest';
import { checkOfflinePin } from '@/features/offline/pin-check';
import { api } from '@/lib/api';
import { db } from '@/mocks/db';
import { useSessionStore } from '@/stores/session-store';

async function signIn(email = 'cashier@pilot.demo') {
  const { accessToken } = await api.auth.login({ email, password: 'demo1234' });
  useSessionStore.getState().signIn(accessToken);
  useSessionStore.getState().setLocation('loc_01MAIN');
  useSessionStore.getState().setDevice('dev_01');
}

function makeOfflineTill(code = '01') {
  db.update((d) => {
    const device = d.devices.find((x) => x.id === 'dev_01')!;
    device.tillCode = code;
    device.offlineTill = true;
    const tenant = d.tenants.find((t) => t.id === device.tenantId)!;
    tenant.offlineSelling = true;
  });
}

const fail = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: ApiError) => e,
  );
const lkr = (rupees: number) => ({ amount: Math.round(rupees * 100), currency: 'LKR' as const });

describe('mock /sync (offline selling)', () => {
  it('refuses a device that is not an offline till', async () => {
    await signIn();
    expect(await fail(api.sync.snapshot())).toMatchObject({
      code: 'OFFLINE_NOT_ALLOWED',
      status: 403,
    });
  });

  it('numbers online sales per till once offline selling is on (D4, D16)', async () => {
    await signIn();
    makeOfflineTill();
    const order = await api.orders.create({
      lines: [{ productId: 'prd_01S01', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    expect(order.number).toBe('MAIN-01-000001');
  });

  it('sells offline from the snapshot and uploads it, flagging offline approvals', async () => {
    await signIn();
    makeOfflineTill();
    const snapshot = (await api.sync.snapshot())!;
    expect(snapshot.till).toMatchObject({ tillCode: '01', offlineTill: true });
    expect(snapshot.locationProducts.length).toBeGreaterThan(0);
    expect(snapshot.employees.some((e) => e.offlinePinCheck?.startsWith('mock$'))).toBe(true);
    expect(snapshot.me.tenant.offlineSelling).toBe(true);

    const store = createMemoryStore();
    await applySnapshot(store, snapshot);
    const till = createOfflineTill({ store, appVersion: 'test', checkPin: checkOfflinePin });
    const order = await till.orders.create({
      lines: [{ productId: 'prd_01S01', quantity: 3 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    expect(order.number).toBe('MAIN-01-000001');
    await till.orders.pay(order.id, { method: 'CASH', tendered: lkr(1000) });
    const v = await till.verifyEmployee({ pin: '2222', action: 'pos.invoice.void' });
    await till.orders.void(order.id, {
      verification: { verificationId: v.verificationId, reasonCode: 'MANAGER_INSTRUCTION' },
    });

    const res = await pushOutbox(api.sync, store, { deviceId: 'dev_01', appVersion: 'test' });
    expect(res).toMatchObject({ sent: 1, saved: 1, flagged: 1, pending: 0 });
    const saved = await api.orders.get(order.id);
    expect(saved).toMatchObject({ number: 'MAIN-01-000001', status: 'VOIDED' });

    // Uploading the same record again is a duplicate, not a second sale.
    const again = await api.sync.upload({
      deviceId: 'dev_01',
      deviceTime: new Date().toISOString(),
      appVersion: 'test',
      schemaVersion: 1,
      records: [
        {
          kind: 'order',
          id: order.id,
          createdAt: new Date().toISOString(),
          actor: { employeeId: null, name: 'x' },
          hash: 'same',
          data: {
            order: saved,
            baseVersion: null,
            catalogVersion: '',
            kots: [],
            approvals: [],
            shiftId: null,
          },
        },
      ],
    });
    expect(again.results[0]?.result).toMatch(/MERGED|DUPLICATE/);

    // The next online sale continues after the number the till used.
    const next = await api.orders.create({
      lines: [{ productId: 'prd_01S01', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    expect(next.number).toBe('MAIN-01-000002');

    await signIn('owner@pilot.demo');
    const issues = await api.sync.issues({ status: 'OPEN' });
    expect(issues.items).toEqual([
      expect.objectContaining({ code: 'APPROVED_OFFLINE', recordLabel: 'MAIN-01-000001' }),
    ]);
    const resolved = await api.sync.resolveIssue(issues.items[0]!.id, 'Checked');
    expect(resolved).toMatchObject({ status: 'RESOLVED', note: 'Checked' });
  });
});
