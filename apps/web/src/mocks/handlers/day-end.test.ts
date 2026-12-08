import type { ApiError } from '@rbp/api-client';
import type { SensitiveActionCode } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { api } from '@/lib/api';
import { db } from '@/mocks/db';
import { useSessionStore } from '@/stores/session-store';

async function signInAs(email: string, deviceId: string | null = 'dev_01') {
  const { accessToken } = await api.auth.login({ email, password: 'demo1234' });
  useSessionStore.getState().signIn(accessToken);
  useSessionStore.getState().setLocation('loc_01MAIN');
  useSessionStore.getState().setDevice(deviceId);
}

const fail = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: ApiError) => e,
  );

async function pin(
  code: string,
  action: SensitiveActionCode,
  reasonCode: string,
  comment?: string,
) {
  const { verificationId } = await api.identity.verifyEmployee({ pin: code, action });
  return { verificationId, reasonCode, ...(comment ? { reasonComment: comment } : {}) };
}

const lkr = (rupees: number) => ({ amount: Math.round(rupees * 100), currency: 'LKR' as const });
const MAIN = 'loc_01MAIN';
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 2 × Chicken Kottu + 3 × Fish Bun, paid on this till. */
async function paidSale(method: 'CASH' | 'CARD') {
  const order = await api.orders.create({
    lines: [
      { productId: 'prd_01K01', quantity: 2 },
      { productId: 'prd_01S01', quantity: 3 },
    ],
    adjustmentIds: [],
    status: 'OPEN',
  });
  return api.orders.pay(order.id, method === 'CASH' ? { method, tendered: lkr(3000) } : { method });
}

async function closeOpenShift() {
  const shift = await api.staff.cashShifts.current();
  if (!shift) return;
  await api.staff.cashShifts.close(shift.id, {
    pin: '3333',
    countedCash: shift.expectedCash.amount,
  });
}

describe('mock X report (POS-013, A-421)', () => {
  it("adds up this till's open shift and matches the drawer's expected cash", async () => {
    await signInAs('cashier@pilot.demo');
    const before = await api.tillReports.x();
    const cash = await paidSale('CASH');
    const card = await paidSale('CARD');
    const x = await api.tillReports.x();
    expect(x.shift).toMatchObject({ deviceId: 'dev_01', status: 'OPEN', closedAt: null });
    expect(x.sales.count).toBe(before.sales.count + 2);
    expect(x.sales.net.amount - before.sales.net.amount).toBe(
      cash.totals.total.amount + card.totals.total.amount,
    );
    const method = (r: typeof x, m: string) => r.byMethod.find((p) => p.method === m);
    expect(method(x, 'CARD')!.amount.amount - (method(before, 'CARD')?.amount.amount ?? 0)).toBe(
      card.totals.total.amount,
    );
    expect(x.cash.cashSales.amount - before.cash.cashSales.amount).toBe(cash.totals.total.amount);
    const shift = (await api.staff.cashShifts.current())!;
    expect(x.cash.expected).toEqual(shift.expectedCash);
    expect(x.cash.openingFloat).toEqual(shift.openingFloat);
  });

  it('reads a shift by id, also after its close, and says when the till has no open shift', async () => {
    await signInAs('cashier@pilot.demo');
    const open = (await api.staff.cashShifts.current())!;
    await closeOpenShift();
    const closed = await api.tillReports.x({ shiftId: open.id });
    expect(closed.shift).toMatchObject({ id: open.id, status: 'CLOSED' });
    expect(closed.shift.closedAt).not.toBeNull();
    expect(await fail(api.tillReports.x())).toMatchObject({
      status: 404,
      details: { reason: 'NO_OPEN_SHIFT' },
    });
  });

  it('is for people who run a drawer', async () => {
    await signInAs('kitchen@pilot.demo', null);
    expect(await fail(api.tillReports.x({ deviceId: 'dev_01' }))).toMatchObject({ status: 403 });
  });
});

describe('mock day-end (POS-014, A-422)', () => {
  it('lists the tills with their shifts and waiting uploads', async () => {
    await signInAs('manager@pilot.demo');
    db.update((d) => {
      d.tillUploads.dev_02 = { pendingRecords: 3, oldestPendingAt: '2026-12-08T10:00:00.000Z' };
    });
    const preview = await api.tillReports.dayEndPreview({ locationId: MAIN });
    expect(preview.businessDate).toBe(today());
    expect(preview.dayEnd).toBeNull();
    const counter = preview.tills.find((t) => t.deviceId === 'dev_01')!;
    expect(counter.shifts[0]).toMatchObject({ status: 'OPEN' });
    expect(counter.pendingRecords).toBe(0);
    expect(preview.tills.find((t) => t.deviceId === 'dev_02')).toMatchObject({
      name: 'Waiter Tablet 1',
      pendingRecords: 3,
    });
    // The kitchen display isn't a till.
    expect(preview.tills.some((t) => t.deviceId === 'dev_03')).toBe(false);
    expect(preview.totals.cash.expected).toEqual(preview.shifts[0]!.expected);
  });

  it('refuses while a shift is open, then closes and keeps the totals', async () => {
    await signInAs('manager@pilot.demo');
    const body = async () => ({
      locationId: MAIN,
      businessDate: today(),
      verification: await pin('2222', 'pos.dayEnd.close', 'DAY_END'),
    });
    expect(await fail(api.tillReports.closeDay(await body()))).toMatchObject({
      status: 409,
      details: { reason: 'SHIFTS_OPEN', shifts: [{ deviceName: 'Counter POS 1' }] },
    });
    await closeOpenShift();
    const day = await api.tillReports.closeDay(await body());
    expect(day).toMatchObject({ status: 'CLOSED', forced: null, pendingDevices: [] });
    expect(day.shifts.length).toBeGreaterThan(0);
    expect(await fail(api.tillReports.closeDay(await body()))).toMatchObject({
      status: 409,
      details: { reason: 'DAY_CLOSED' },
    });
    expect((await api.tillReports.dayEnd({ locationId: MAIN, businessDate: today() })).id).toBe(
      day.id,
    );
    const [event] = (await api.audit.list({ action: 'pos.dayEnd.close' })).items;
    expect(event).toMatchObject({ employee: { fullName: 'Suresh Kumar' } });
  });

  it('waits for tills with sales to upload, completes by itself, or is forced with a reason', async () => {
    await signInAs('cashier@pilot.demo');
    await closeOpenShift();
    await signInAs('manager@pilot.demo');
    db.update((d) => {
      d.tillUploads.dev_02 = { pendingRecords: 3, oldestPendingAt: null };
    });
    const businessDate = today();
    const refused = await fail(
      api.tillReports.closeDay({
        locationId: MAIN,
        businessDate,
        verification: await pin('2222', 'pos.dayEnd.close', 'DAY_END'),
      }),
    );
    expect(refused).toMatchObject({
      status: 409,
      details: {
        reason: 'SALES_PENDING_SYNC',
        devices: [{ deviceId: 'dev_02', name: 'Waiter Tablet 1', pendingRecords: 3 }],
      },
    });
    expect((await api.tillReports.dayEndPreview({ locationId: MAIN })).dayEnd).toMatchObject({
      status: 'PENDING',
      pendingDevices: [{ deviceId: 'dev_02' }],
    });

    // A forced close needs a force reason (not the plain day-end one).
    expect(
      await fail(
        api.tillReports.closeDay({
          locationId: MAIN,
          businessDate,
          verification: await pin('2222', 'pos.dayEnd.close', 'DAY_END'),
          force: true,
        }),
      ),
    ).toMatchObject({ status: 428 });
    // A cashier can't approve it.
    expect(
      await fail(api.identity.verifyEmployee({ pin: '3333', action: 'pos.dayEnd.force' })),
    ).toMatchObject({ code: 'EMPLOYEE_NOT_AUTHORIZED' });

    const forced = await api.tillReports.closeDay({
      locationId: MAIN,
      businessDate,
      verification: await pin('2222', 'pos.dayEnd.force', 'TILL_BROKEN', 'Tablet dropped'),
      force: true,
    });
    expect(forced).toMatchObject({
      status: 'FORCED',
      forced: { reasonCode: 'TILL_BROKEN', comment: 'Tablet dropped', approvedBy: 'Suresh Kumar' },
      pendingDevices: [{ deviceId: 'dev_02', pendingRecords: 3 }],
    });
  });

  it('completes a pending day-end once the tills have uploaded', async () => {
    await signInAs('cashier@pilot.demo');
    await closeOpenShift();
    await signInAs('manager@pilot.demo');
    db.update((d) => {
      d.tillUploads.dev_02 = { pendingRecords: 1, oldestPendingAt: null };
    });
    await fail(
      api.tillReports.closeDay({
        locationId: MAIN,
        businessDate: today(),
        verification: await pin('2222', 'pos.dayEnd.close', 'DAY_END'),
      }),
    );
    db.update((d) => {
      d.tillUploads.dev_02 = { pendingRecords: 0, oldestPendingAt: null };
    });
    const day = await api.tillReports.dayEnd({ locationId: MAIN, businessDate: today() });
    expect(day).toMatchObject({ status: 'CLOSED', pendingDevices: [] });
    expect(day.closedAt).not.toBeNull();
  });

  it('is for owners and managers', async () => {
    await signInAs('cashier@pilot.demo');
    expect(await fail(api.tillReports.dayEndPreview({ locationId: MAIN }))).toMatchObject({
      status: 403,
    });
  });
});
