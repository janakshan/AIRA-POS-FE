import type {
  CashShift,
  DayEnd,
  DayEndPendingDevice,
  DayEndPreview,
  DayEndShift,
  DayEndTill,
  PaymentMethod,
  TillFigures,
  XReport,
} from '@rbp/types';
import { newId, nowIso } from '@rbp/utils';
import { closeDaySchema } from '@rbp/validation';
import { http, HttpResponse } from 'msw';
import { recordAudit, requireVerifiedAction } from '../audit';
import { type MockContext, requirePermission, resolveContext } from '../context';
import { db } from '../db';
import type { CashShiftRecord } from '../db/seed';
import { API, handle, MockHttpError, parseBody } from '../http';
import { requireLocationAccess } from '../location';
import { localDate, money } from '../reports';
import type { OrderRecord } from './orders';
import { cashShiftView } from './staff';

/**
 * POS-013 X report and POS-014 location day-end (BACKEND_TICKET_OFFLINE_06; A-421, A-422). The
 * server has neither yet, so the mock holds the rules: plain sums over the mock's orders,
 * payments and drawer shifts. "Waiting uploads" per till come from `tillUploads` (0 unless a test
 * sets it), standing in for the offline tills' heartbeat (OFFLINE-12).
 */

/** [start, end] ISO of a local date. */
function dayBounds(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  const start = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  end.setMilliseconds(-1);
  return { start: start.toISOString(), end: end.toISOString() };
}

const within = (iso: string | undefined, from: string, to: string) =>
  !!iso && iso >= from && iso <= to;

/**
 * The figures of some orders over a time window. Sales are orders paid in the window (voided
 * ones too: they were sales); payments and refunds count when they were taken; the cash block is
 * the drawer shifts' own (float + cash sales − cash refunds ± cash in / out).
 */
function tillFigures(
  ctx: MockContext,
  orders: OrderRecord[],
  from: string,
  to: string,
  drawers: CashShift[],
  customerPayments: { amount: number; method: string }[] = [],
): TillFigures {
  const m = (amount: number) => money(ctx, amount);
  const sold = orders.filter(
    (o) => (o.status === 'PAID' || o.status === 'VOIDED') && within(o.paidAt, from, to),
  );
  const sum = (f: (o: OrderRecord) => number) => sold.reduce((n, o) => n + f(o), 0);
  const byMethod = new Map<PaymentMethod, { count: number; amount: number }>();
  const refundsBy = new Map<PaymentMethod, number>();
  let refundCount = 0;
  let refundTotal = 0;
  for (const o of orders) {
    for (const p of o.payments) {
      if (!within(p.createdAt, from, to)) continue;
      if (p.kind === 'SALE') {
        const row = byMethod.get(p.method) ?? { count: 0, amount: 0 };
        byMethod.set(p.method, { count: row.count + 1, amount: row.amount + p.amount.amount });
      } else {
        refundCount += 1;
        refundTotal += p.amount.amount;
        refundsBy.set(p.method, (refundsBy.get(p.method) ?? 0) + p.amount.amount);
      }
    }
  }
  const cancelledIn = (status: OrderRecord['status']) =>
    orders.filter((o) => o.status === status && within(o.cancellation?.at, from, to));
  const voided = cancelledIn('VOIDED');
  const onAccount = new Map<string, number>();
  for (const p of customerPayments)
    onAccount.set(p.method, (onAccount.get(p.method) ?? 0) + p.amount);
  const drawer = (f: (s: CashShift) => number) => m(drawers.reduce((n, s) => n + f(s), 0));
  const events = (s: CashShift, type: 'CASH_IN' | 'CASH_OUT') =>
    s.events.filter((e) => e.type === type).reduce((n, e) => n + e.amount.amount, 0);
  return {
    sales: {
      count: sold.length,
      gross: m(sum((o) => o.totals.subtotal.amount)),
      discounts: m(sum((o) => o.totals.discountTotal.amount)),
      serviceCharge: m(sum((o) => o.totals.serviceCharge.amount)),
      charges: m(sum((o) => o.totals.charges.reduce((n, c) => n + c.amount.amount, 0))),
      tax: m(sum((o) => o.totals.tax.amount)),
      net: m(sum((o) => o.totals.total.amount)),
    },
    byMethod: [...byMethod].map(([method, r]) => ({
      method,
      count: r.count,
      amount: m(r.amount),
    })),
    refunds: {
      count: refundCount,
      amount: m(refundTotal),
      byMethod: [...refundsBy].map(([method, amount]) => ({ method, amount: m(amount) })),
    },
    voids: {
      count: voided.length,
      amount: m(voided.reduce((n, o) => n + o.totals.total.amount, 0)),
    },
    cancelled: { count: cancelledIn('CANCELLED').length },
    customerPayments: {
      count: customerPayments.length,
      amount: m(customerPayments.reduce((n, p) => n + p.amount, 0)),
      byMethod: [...onAccount].map(([method, amount]) => ({ method, amount: m(amount) })),
    },
    // The mock's drawers don't take payments on account (cashShiftView), so neither does this.
    cash: {
      openingFloat: drawer((s) => s.openingFloat.amount),
      cashSales: drawer((s) => s.cashSales.amount),
      cashRefunds: drawer((s) => s.cashRefunds.amount),
      cashIn: drawer((s) => events(s, 'CASH_IN')),
      cashOut: drawer((s) => events(s, 'CASH_OUT')),
      cashOnAccount: m(0),
      expected: drawer((s) => s.expectedCash.amount),
    },
  };
}

const ordersOf = (ctx: MockContext, keep: (o: OrderRecord) => boolean) =>
  (db.get().orders as OrderRecord[]).filter((o) => o.tenantId === ctx.me.tenant.id && keep(o));

function xReport(ctx: MockContext, s: CashShiftRecord): XReport {
  const view = cashShiftView(db.get(), s);
  const to = s.closedAt ?? nowIso();
  const orders = ordersOf(ctx, (o) => o.deviceId === s.deviceId);
  const open = orders.filter((o) => o.status === 'OPEN' || o.status === 'HELD');
  return {
    generatedAt: nowIso(),
    shift: {
      id: s.id,
      number: s.number,
      deviceId: s.deviceId,
      deviceName: s.deviceName,
      tillCode: null,
      status: s.status,
      openedAt: s.openedAt,
      openedBy: s.openedBy.name,
      closedAt: s.closedAt ?? null,
    },
    ...tillFigures(ctx, orders, s.openedAt, to, [view]),
    openOrders: {
      count: open.length,
      amount: money(
        ctx,
        open.reduce((n, o) => n + o.totals.total.amount, 0),
      ),
    },
  };
}

const shiftsOf = (ctx: MockContext) =>
  db.get().cashShifts.filter((s) => s.tenantId === ctx.me.tenant.id);

/** The day's shifts at a location: opened that day, or still open from before. */
const dayShifts = (ctx: MockContext, locationId: string, date: string) =>
  shiftsOf(ctx)
    .filter(
      (s) =>
        s.locationId === locationId &&
        (localDate(s.openedAt) === date || (s.status === 'OPEN' && localDate(s.openedAt) < date)),
    )
    .sort((a, b) => b.openedAt.localeCompare(a.openedAt));

const toDayEndShift = (s: CashShift): DayEndShift => ({
  id: s.id,
  number: s.number,
  deviceName: s.deviceName,
  status: s.status,
  expected: s.expectedCash,
  counted: s.countedCash ?? null,
  variance: s.variance ?? null,
});

/** Tills of the location: selling devices, and any device that ran a shift that day. */
function tillsOf(ctx: MockContext, locationId: string, shifts: CashShiftRecord[]): DayEndTill[] {
  const state = db.get();
  const ids = new Set(shifts.map((s) => s.deviceId));
  return state.devices
    .filter(
      (d) =>
        d.tenantId === ctx.me.tenant.id &&
        d.locationId === locationId &&
        ((d.isActive && (d.type === 'POS_TERMINAL' || d.type === 'TABLET')) || ids.has(d.id)),
    )
    .map((d) => {
      const up = state.tillUploads[d.id];
      return {
        deviceId: d.id,
        name: d.name,
        tillCode: null,
        shifts: shifts
          .filter((s) => s.deviceId === d.id)
          .map((s) => ({
            id: s.id,
            number: s.number,
            status: s.status,
            openedBy: s.openedBy.name,
          })),
        pendingRecords: up?.pendingRecords ?? 0,
        oldestPendingAt: up?.oldestPendingAt ?? null,
        lastSeenAt: state.deviceLastSeen[d.id] ?? null,
      };
    });
}

function dayTotals(ctx: MockContext, locationId: string, date: string, shifts: CashShiftRecord[]) {
  const { start, end } = dayBounds(date);
  const state = db.get();
  return tillFigures(
    ctx,
    ordersOf(ctx, (o) => o.locationId === locationId),
    start,
    end,
    shifts.map((s) => cashShiftView(state, s)),
    state.customerPayments
      .filter(
        (p) =>
          p.tenantId === ctx.me.tenant.id &&
          p.locationId === locationId &&
          within(p.at, start, end),
      )
      .map((p) => ({ amount: p.amount.amount, method: p.method })),
  );
}

const publicDayEnd = ({ tenantId: _t, ...d }: DayEnd & { tenantId: string }): DayEnd => d;

/**
 * The stored day-end of a location and date. A PENDING one completes by itself once every till
 * it waited for has uploaded (D7); its totals are worked out again at that moment.
 */
function storedDayEnd(ctx: MockContext, locationId: string, date: string) {
  const record = db
    .get()
    .dayEnds.find(
      (d) =>
        d.tenantId === ctx.me.tenant.id && d.locationId === locationId && d.businessDate === date,
    );
  if (!record || record.status !== 'PENDING') return record ?? null;
  const uploads = db.get().tillUploads;
  if (record.pendingDevices.some((p) => (uploads[p.deviceId]?.pendingRecords ?? 0) > 0))
    return record;
  const shifts = dayShifts(ctx, locationId, date);
  const done = {
    ...record,
    status: 'CLOSED' as const,
    closedAt: nowIso(),
    totals: dayTotals(ctx, locationId, date, shifts),
    pendingDevices: [],
  };
  db.update((d) => {
    d.dayEnds = d.dayEnds.map((x) => (x.id === record.id ? done : x));
  });
  return done;
}

function dayParams(ctx: MockContext, url: URL) {
  const locationId = url.searchParams.get('locationId') ?? ctx.me.currentLocation?.id ?? '';
  requireLocationAccess(ctx, locationId);
  const date = url.searchParams.get('businessDate');
  return {
    locationId,
    businessDate: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDate(new Date()),
  };
}

export const dayEndHandlers = [
  /** POS-013: a shift's X report; default this device's open shift. */
  http.get(
    `${API}/reports/x`,
    handle(({ request }) => {
      const ctx = resolveContext(request);
      if (!ctx.permissions.has('pos.dayEnd.close')) requirePermission(ctx, 'pos.drawer.open');
      const url = new URL(request.url);
      const shiftId = url.searchParams.get('shiftId');
      const deviceId = url.searchParams.get('deviceId') ?? ctx.me.device?.id;
      const shift = shiftsOf(ctx).find((s) =>
        shiftId ? s.id === shiftId : s.deviceId === deviceId && s.status === 'OPEN',
      );
      if (!shift) {
        throw new MockHttpError('NOT_FOUND', 404, 'No open shift on this till', {
          reason: 'NO_OPEN_SHIFT',
        });
      }
      requireLocationAccess(ctx, shift.locationId);
      return HttpResponse.json(xReport(ctx, shift));
    }),
  ),

  /** POS-014: the location's tills, shifts and totals for the day. */
  http.get(
    `${API}/reports/day-end/preview`,
    handle(({ request }) => {
      const ctx = resolveContext(request);
      requirePermission(ctx, 'pos.dayEnd.close');
      const { locationId, businessDate } = dayParams(ctx, new URL(request.url));
      const shifts = dayShifts(ctx, locationId, businessDate);
      const state = db.get();
      const dayEnd = storedDayEnd(ctx, locationId, businessDate);
      const preview: DayEndPreview = {
        locationId: locationId as DayEndPreview['locationId'],
        businessDate,
        generatedAt: nowIso(),
        tills: tillsOf(ctx, locationId, shifts),
        shifts: shifts.map((s) => toDayEndShift(cashShiftView(state, s))),
        totals: dayTotals(ctx, locationId, businessDate, shifts),
        dayEnd: dayEnd ? publicDayEnd(dayEnd) : null,
      };
      return HttpResponse.json(preview);
    }),
  ),

  http.get(
    `${API}/reports/day-end`,
    handle(({ request }) => {
      const ctx = resolveContext(request);
      requirePermission(ctx, 'pos.dayEnd.close');
      const { locationId, businessDate } = dayParams(ctx, new URL(request.url));
      const dayEnd = storedDayEnd(ctx, locationId, businessDate);
      if (!dayEnd) throw new MockHttpError('NOT_FOUND', 404, 'The day has not been closed');
      return HttpResponse.json(publicDayEnd(dayEnd));
    }),
  ),

  /**
   * Close the day. 409 SHIFTS_OPEN while a shift is open; 409 SALES_PENDING_SYNC (a PENDING
   * day-end is kept) while a till waits to upload, unless forced with a reason.
   */
  http.post(
    `${API}/reports/day-end`,
    handle(async ({ request }) => {
      const ctx = resolveContext(request);
      requirePermission(ctx, 'pos.dayEnd.close');
      const input = await parseBody(request, closeDaySchema);
      requireLocationAccess(ctx, input.locationId);
      const { locationId, businessDate } = input;
      const existing = storedDayEnd(ctx, locationId, businessDate);
      if (existing && existing.status !== 'PENDING') {
        throw new MockHttpError('CONFLICT', 409, 'The day is already closed', {
          reason: 'DAY_CLOSED',
          status: existing.status,
        });
      }
      const shifts = dayShifts(ctx, locationId, businessDate);
      const open = shifts.filter((s) => s.status === 'OPEN');
      if (open.length) {
        throw new MockHttpError('CONFLICT', 409, 'Close every shift first', {
          reason: 'SHIFTS_OPEN',
          shifts: open.map((s) => ({ id: s.id, number: s.number, deviceName: s.deviceName })),
        });
      }
      const verified = requireVerifiedAction(
        ctx,
        input.verification,
        input.force ? 'pos.dayEnd.force' : 'pos.dayEnd.close',
      );
      const pending: DayEndPendingDevice[] = tillsOf(ctx, locationId, shifts)
        .filter((t) => t.pendingRecords > 0)
        .map(({ shifts: _s, ...t }) => t);
      const state = db.get();
      const at = nowIso();
      const status = !pending.length ? 'CLOSED' : input.force ? 'FORCED' : 'PENDING';
      const record: DayEnd & { tenantId: string } = {
        id: existing?.id ?? newId('dye'),
        tenantId: ctx.me.tenant.id,
        locationId: locationId as DayEnd['locationId'],
        businessDate,
        status,
        requestedAt: at,
        requestedBy: ctx.me.user.displayName,
        closedAt: status === 'PENDING' ? null : at,
        forced:
          status === 'FORCED'
            ? {
                reasonCode: verified.reason.code,
                reasonLabel: verified.reason.label,
                ...(verified.reason.comment ? { comment: verified.reason.comment } : {}),
                approvedBy: verified.employee.fullName,
              }
            : null,
        totals: dayTotals(ctx, locationId, businessDate, shifts),
        shifts: shifts.map((s) => toDayEndShift(cashShiftView(state, s))),
        provisional: [],
        pendingDevices: pending,
        lateRecords: 0,
      };
      db.update((d) => {
        d.dayEnds = [...d.dayEnds.filter((x) => x.id !== record.id), record];
      });
      recordAudit(ctx, {
        action: status === 'FORCED' ? 'pos.dayEnd.force' : 'pos.dayEnd.close',
        entity: 'day-end',
        entityId: record.id,
        entityLabel: `${businessDate} · ${status}${pending.length ? ` · ${pending.map((p) => p.name).join(', ')} waiting` : ''}`,
        before: existing ? { status: existing.status } : null,
        after: { status },
        verified,
      });
      if (status === 'PENDING') {
        throw new MockHttpError('CONFLICT', 409, 'Tills still have sales to upload', {
          reason: 'SALES_PENDING_SYNC',
          dayEndId: record.id,
          devices: pending,
        });
      }
      return HttpResponse.json(publicDayEnd(record), { status: 201 });
    }),
  ),
];
