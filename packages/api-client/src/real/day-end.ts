import type {
  CloseDayRequest,
  DayEnd,
  DayEndParams,
  DayEndPendingDevice,
  DayEndPreview,
  DayEndShift,
  Money,
  ProvisionalFigures,
  TillFigures,
  XReport,
  XReportParams,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import { ApiError } from '../errors';
import type { RealContext } from './context';
import { compact, iso, money, p, type Client, type Row } from './http';

/**
 * POS-013 X report and POS-014 day-end (OFFLINE-06, A-421, A-422), checked against pos_backend
 * a988368. The server sends plain minor units; the screens get Money.
 */
export function realTillReports(client: Client, ctx: RealContext) {
  const m = (amount: unknown): Money =>
    money(typeof amount === 'number' ? amount : 0, ctx.currency);
  /**
   * OFFLINE-17 X1: `expectedCash`, `cashSales`, `cashRefunds`, `net` (was `cash`); only the
   * figures present. An older till's `cash` still means its expected cash.
   */
  const figures = (raw: unknown): ProvisionalFigures => {
    const r = (raw ?? {}) as Row;
    const pick = (...keys: string[]) => keys.map((k) => r[k]).find((v) => typeof v === 'number');
    const out: ProvisionalFigures = {};
    const net = pick('net');
    const expectedCash = pick('expectedCash', 'cash');
    const cashSales = pick('cashSales');
    const cashRefunds = pick('cashRefunds');
    if (net !== undefined) out.net = m(net);
    if (expectedCash !== undefined) out.expectedCash = m(expectedCash);
    if (cashSales !== undefined) out.cashSales = m(cashSales);
    if (cashRefunds !== undefined) out.cashRefunds = m(cashRefunds);
    return out;
  };
  const methods = (rows: unknown) =>
    ((rows as Row[] | undefined) ?? []).map((r) => ({
      method: r.method,
      count: typeof r.count === 'number' ? r.count : 0,
      amount: m(r.amount),
    }));

  const toFigures = (r: Row = {}): TillFigures => {
    const s = r.sales ?? {};
    const c = r.cash ?? {};
    return {
      sales: {
        count: s.count ?? 0,
        gross: m(s.gross),
        discounts: m(s.discounts),
        serviceCharge: m(s.serviceCharge),
        charges: m(s.charges),
        tax: m(s.tax),
        net: m(s.net),
      },
      byMethod: methods(r.byMethod),
      refunds: {
        count: r.refunds?.count ?? 0,
        amount: m(r.refunds?.amount),
        byMethod: methods(r.refunds?.byMethod).map(({ method, amount }) => ({ method, amount })),
      },
      voids: { count: r.voids?.count ?? 0, amount: m(r.voids?.amount) },
      cancelled: { count: r.cancelled?.count ?? 0 },
      customerPayments: {
        count: r.customerPayments?.count ?? 0,
        amount: m(r.customerPayments?.amount),
        byMethod: methods(r.customerPayments?.byMethod).map(({ method, amount }) => ({
          method,
          amount,
        })),
      },
      cash: {
        openingFloat: m(c.openingFloat),
        cashSales: m(c.cashSales),
        cashRefunds: m(c.cashRefunds),
        cashIn: m(c.cashIn),
        cashOut: m(c.cashOut),
        cashOnAccount: m(c.cashOnAccount),
        expected: m(c.expected),
      },
    };
  };

  const toShift = (s: Row): DayEndShift => ({
    id: s.id,
    number: s.number,
    deviceName: s.deviceName ?? '',
    status: s.status ?? 'CLOSED',
    expected: m(s.expected),
    counted: typeof s.counted === 'number' ? m(s.counted) : null,
    variance: typeof s.variance === 'number' ? m(s.variance) : null,
  });

  const toPending = (d: Row): DayEndPendingDevice => ({
    deviceId: d.deviceId,
    name: d.name ?? '',
    tillCode: d.tillCode ?? null,
    pendingRecords: d.pendingRecords ?? 0,
    oldestPendingAt: d.oldestPendingAt ?? null,
    lastSeenAt: d.lastSeenAt ?? null,
  });

  const toDayEnd = (r: Row): DayEnd => ({
    id: r.id,
    locationId: r.locationId,
    businessDate: String(r.businessDate).slice(0, 10),
    status: r.status,
    requestedAt: iso(r.requestedAt),
    requestedBy: r.requestedBy ?? '',
    closedAt: r.closedAt ? iso(r.closedAt) : null,
    // The server: `force` { reasonCode, comment } on a FORCED day, `approvedBy` { employeeId, name }.
    forced: r.force?.reasonCode
      ? compact({
          reasonCode: r.force.reasonCode as string,
          comment: r.force.comment ?? undefined,
          approvedBy: (r.approvedBy?.name as string | undefined) ?? '',
        })
      : null,
    totals: toFigures(r.totals),
    shifts: ((r.shifts as Row[] | undefined) ?? []).map(toShift),
    provisional: ((r.provisional as Row[] | undefined) ?? []).map((x) => ({
      shiftId: x.shiftId,
      tillTotals: figures(x.tillTotals),
      difference: figures(x.difference),
    })),
    pendingDevices: ((r.pendingDevices as Row[] | undefined) ?? []).map(toPending),
    lateRecords: r.lateRecords ?? 0,
  });

  /** The server needs the date; the contract's default is today (this device's date). */
  const dayQuery = (params: DayEndParams) => ({
    locationId: params.locationId,
    businessDate: params.businessDate ?? localDay(),
  });

  const tillReports: RbpApi['tillReports'] = {
    // The server needs shiftId or deviceId: neither = this device's open shift. No open shift is
    // 404 there; the screens know it as reason NO_OPEN_SHIFT.
    x: async (params: XReportParams = {}, signal?: AbortSignal) => {
      const query = params.shiftId
        ? { shiftId: params.shiftId }
        : { deviceId: params.deviceId ?? ctx.me?.device?.id };
      const noShift = () =>
        new ApiError('NOT_FOUND', 'No open shift on this till', 404, {
          details: { reason: 'NO_OPEN_SHIFT' },
        });
      if (!query.shiftId && !query.deviceId) throw noShift();
      const r = await client
        .get<Row>(p('/reports/x'), { query: compact(query), signal })
        .catch((e: unknown) => {
          throw !query.shiftId && e instanceof ApiError && e.status === 404 ? noShift() : e;
        });
      const s = r.shift ?? {};
      return {
        ...toFigures(r),
        generatedAt: iso(r.generatedAt),
        shift: {
          id: s.id,
          number: s.number,
          deviceId: s.deviceId,
          deviceName: s.deviceName ?? '',
          tillCode: s.tillCode ?? null,
          status: s.status,
          openedAt: iso(s.openedAt),
          openedBy: s.openedBy ?? '',
          closedAt: s.closedAt ? iso(s.closedAt) : null,
        },
        openOrders: { count: r.openOrders?.count ?? 0, amount: m(r.openOrders?.amount) },
      } satisfies XReport;
    },
    // Not in the backend ticket: asked for with A-422 (the screen needs the tills before closing).
    dayEndPreview: async (params: DayEndParams, signal?: AbortSignal) => {
      const r = await client.get<Row>(p('/reports/day-end/preview'), {
        query: dayQuery(params),
        signal,
      });
      return {
        locationId: r.locationId,
        businessDate: String(r.businessDate).slice(0, 10),
        // The server's preview has no time of its own: it is read now.
        generatedAt: r.generatedAt ? iso(r.generatedAt) : new Date().toISOString(),
        tills: ((r.tills as Row[] | undefined) ?? []).map((t) => ({
          ...toPending(t),
          // The server lists them oldest first; the screen shows the newest first.
          shifts: ((t.shifts as Row[] | undefined) ?? [])
            .map((s) => ({
              id: s.id,
              number: s.number,
              status: s.status,
              openedBy: s.openedBy ?? '',
            }))
            .reverse(),
        })),
        shifts: ((r.shifts as Row[] | undefined) ?? []).map(toShift),
        totals: toFigures(r.totals),
        dayEnd: r.dayEnd ? toDayEnd(r.dayEnd) : null,
      } satisfies DayEndPreview;
    },
    dayEnd: async (params: DayEndParams, signal?: AbortSignal) =>
      toDayEnd(await client.get<Row>(p('/reports/day-end'), { query: dayQuery(params), signal })),
    // The server takes the PIN proof alone and the force reason as its own block.
    closeDay: async (body: CloseDayRequest) =>
      toDayEnd(
        await client.post<Row>(
          p('/reports/day-end'),
          compact({
            locationId: body.locationId,
            businessDate: body.businessDate,
            verification: { verificationId: body.verification.verificationId },
            force: body.force
              ? compact({
                  reasonCode: body.verification.reasonCode,
                  comment: body.verification.reasonComment,
                })
              : undefined,
          }),
        ),
      ),
  };
  return { tillReports };
}

/** Today as YYYY-MM-DD on this device. */
function localDay(now = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
