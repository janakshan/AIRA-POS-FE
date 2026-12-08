import type {
  CloseDayRequest,
  DayEnd,
  DayEndParams,
  DayEndPendingDevice,
  DayEndPreview,
  DayEndShift,
  Money,
  TillFigures,
  XReport,
  XReportParams,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import type { RealContext } from './context';
import { compact, iso, money, p, type Client, type Row } from './http';

/**
 * POS-013 X report and POS-014 day-end, per BACKEND_TICKET_OFFLINE_06 (A-421, A-422). The server
 * doesn't have them yet: the X report buttons are behind Capability `xReport` and the day-end
 * screen is a release-2 nav item, so nothing calls these in real mode until it ships. The server
 * sends plain minor units; the screens get Money.
 */
export function realTillReports(client: Client, ctx: RealContext) {
  const m = (amount: unknown): Money =>
    money(typeof amount === 'number' ? amount : 0, ctx.currency);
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
    forced: r.forcedReasonCode
      ? compact({
          reasonCode: r.forcedReasonCode,
          comment: r.forcedComment ?? undefined,
          approvedBy: r.approvedBy ?? r.approvedByName ?? '',
        })
      : null,
    totals: toFigures(r.totals),
    shifts: ((r.shifts as Row[] | undefined) ?? []).map(toShift),
    provisional: ((r.provisional as Row[] | undefined) ?? []).map((x) => ({
      shiftId: x.shiftId,
      tillTotals: { net: m(x.tillTotals?.net), cash: m(x.tillTotals?.cash) },
      difference: { net: m(x.difference?.net), cash: m(x.difference?.cash) },
    })),
    pendingDevices: ((r.pendingDevices as Row[] | undefined) ?? []).map(toPending),
    lateRecords: r.lateRecords ?? 0,
  });

  const tillReports: RbpApi['tillReports'] = {
    x: async (params: XReportParams = {}, signal?: AbortSignal) => {
      const r = await client.get<Row>(p('/reports/x'), { query: compact({ ...params }), signal });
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
        query: compact({ ...params }),
        signal,
      });
      return {
        locationId: r.locationId,
        businessDate: String(r.businessDate).slice(0, 10),
        generatedAt: iso(r.generatedAt),
        tills: ((r.tills as Row[] | undefined) ?? []).map((t) => ({
          ...toPending(t),
          shifts: ((t.shifts as Row[] | undefined) ?? []).map((s) => ({
            id: s.id,
            number: s.number,
            status: s.status,
            openedBy: s.openedBy ?? '',
          })),
        })),
        shifts: ((r.shifts as Row[] | undefined) ?? []).map(toShift),
        totals: toFigures(r.totals),
        dayEnd: r.dayEnd ? toDayEnd(r.dayEnd) : null,
      } satisfies DayEndPreview;
    },
    dayEnd: async (params: DayEndParams, signal?: AbortSignal) =>
      toDayEnd(
        await client.get<Row>(p('/reports/day-end'), { query: compact({ ...params }), signal }),
      ),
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
