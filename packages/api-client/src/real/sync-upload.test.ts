import type { UploadRecord } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { batches, combine } from './sync';
import { computeTotals } from '@rbp/utils';
import { childId, tillTotals, toServerRecords } from './sync-upload';

const base = {
  id: 'x',
  createdAt: '2026-12-09T04:00:00.000Z',
  actor: { employeeId: 'emp_02', name: 'Suresh' },
  hash: 'h',
};
const ok = (rec: unknown) => {
  const out = toServerRecords(rec as UploadRecord);
  if ('refuse' in out) throw new Error(out.refuse.code);
  return out.records;
};

describe('childId', () => {
  it('is stable, keeps the prefix and differs per place', () => {
    const a = childId('rtl', 'rtn_01M9CEXK25XFGRN9JATPXP4JDD', 0);
    expect(a).toBe(childId('rtl', 'rtn_01M9CEXK25XFGRN9JATPXP4JDD', 0));
    expect(a).toMatch(/^rtl_[0-9A-Z]{26}$/);
    expect(a).not.toBe(childId('rtl', 'rtn_01M9CEXK25XFGRN9JATPXP4JDD', 1));
    expect(a.slice(4, 28)).toBe('01M9CEXK25XFGRN9JATPXP4J');
  });
});

describe('toServerRecords', () => {
  it('sends a drawer opening as drawerEvent under the cde_ prefix (OFFLINE-16)', () => {
    const [r] = ok({
      ...base,
      id: 'drw_01M9CEXK25XFGRN9JATPXP4JDD',
      kind: 'drawerOpen',
      data: {
        eventId: 'drw_01M9CEXK25XFGRN9JATPXP4JDD',
        shiftId: 'sft_1',
        verifiedOffline: {
          employeeId: 'emp_02',
          employeeName: 'S',
          action: 'pos.drawer.open',
          at: '2026-12-09T07:00:00.000Z',
          reasonCode: 'CHANGE',
          reasonComment: 'coins',
        },
      },
    });
    expect(r).toMatchObject({
      kind: 'drawerEvent',
      id: 'cde_01M9CEXK25XFGRN9JATPXP4JDD',
      data: {
        shiftId: 'sft_1',
        at: '2026-12-09T07:00:00.000Z',
        reasonCode: 'CHANGE',
        reasonComment: 'coins',
        verifiedOffline: { employeeId: 'emp_02', at: '2026-12-09T07:00:00.000Z' },
      },
    });
    // The till's action name is left out: the server knows which one a drawer opening needs.
    expect((r!.data.verifiedOffline as Record<string, unknown>).action).toBeUndefined();
  });

  it('sends a cash event with its time and the approval without the till action name', () => {
    const [r] = ok({
      ...base,
      id: 'sfe_1',
      kind: 'cashEvent',
      data: {
        shiftId: 'sft_1',
        type: 'CASH_OUT',
        amount: 500,
        note: '',
        verifiedOffline: {
          employeeId: 'emp_02',
          employeeName: 'S',
          at: base.createdAt,
          action: 'x',
        },
      },
    });
    expect(r!.data).toEqual({
      shiftId: 'sft_1',
      type: 'CASH_OUT',
      amount: 500,
      at: base.createdAt,
      verifiedOffline: { employeeId: 'emp_02', employeeName: 'S', at: base.createdAt },
    });
  });

  it("keys a shift close by the shift's own id", () => {
    const [r] = ok({
      ...base,
      id: 'sft_1:close',
      kind: 'shiftClose',
      data: {
        shiftId: 'sft_1',
        countedCash: 1000,
        expectedCash: 1200,
        cashSales: 900,
        cashRefunds: 200,
        note: 'short',
        verifiedOffline: { employeeId: 'emp_02', employeeName: 'S', at: base.createdAt },
      },
    });
    expect(r).toMatchObject({
      kind: 'shiftClose',
      id: 'sft_1',
      data: {
        closedAt: base.createdAt,
        countedCash: 1000,
        closedByEmployeeId: 'emp_02',
        tillTotals: { expectedCash: 1200, cashSales: 900, cashRefunds: 200 },
      },
    });
  });
});

describe('combine', () => {
  it('is CREATED when every part is, and keeps DUPLICATE', () => {
    expect(combine('o', [{ result: 'CREATED' }, { result: 'CREATED' }])).toEqual({
      id: 'o',
      result: 'CREATED',
    });
    expect(combine('o', [{ result: 'DUPLICATE' }])).toEqual({ id: 'o', result: 'DUPLICATE' });
  });

  it("merges the parts' issues", () => {
    const res = combine('o', [
      { result: 'NEEDS_ATTENTION', issues: [{ id: 'a' }] },
      { result: 'NEEDS_ATTENTION', issues: [{ id: 'b' }] },
    ]);
    expect(res).toMatchObject({ result: 'NEEDS_ATTENTION', issues: [{ id: 'a' }, { id: 'b' }] });
  });

  it('waits when only a later part is refused for now (the order is saved)', () => {
    expect(
      combine('o', [
        { result: 'CREATED' },
        { result: 'REJECTED', error: { code: 'RATE_LIMITED', retry: true } },
      ]),
    ).toBeNull();
  });

  it('refuses for good with the server code', () => {
    expect(
      combine('o', [
        { result: 'REJECTED', error: { code: 'TOO_OLD', message: 'old', retry: false } },
      ]),
    ).toEqual({
      id: 'o',
      result: 'REJECTED',
      error: { code: 'TOO_OLD', message: 'old', retry: false },
    });
  });
});

describe('upload batches (FRONTEND_TICKET_OFFLINE_08)', () => {
  const group = (id: string, n: number, pad = 0) => ({
    id,
    records: Array.from({ length: n }, (_, i) => ({ id: `${id}-${i}`, note: 'x'.repeat(pad) })),
  });

  it('at most 50 server records, a record never apart from its parts', () => {
    const out = batches([group('a', 30), group('b', 15), group('c', 10)], 50);
    expect(out.map((b) => b.map((g) => g.id))).toEqual([['a', 'b'], ['c']]);
  });

  it('stops a batch before it passes the byte limit (413 over 5 MB)', () => {
    const big = [group('a', 1, 400), group('b', 1, 400), group('c', 1, 400)];
    const out = batches(big, 50, 1_000);
    expect(out.map((b) => b.map((g) => g.id))).toEqual([['a', 'b'], ['c']]);
    for (const b of out)
      expect(JSON.stringify(b.flatMap((g) => g.records)).length).toBeLessThanOrEqual(1_000);
  });

  it('a single record over the limit goes alone', () => {
    const out = batches([group('a', 1, 10), group('huge', 1, 5_000), group('c', 1, 10)], 50, 1_000);
    expect(out.map((b) => b.map((g) => g.id))).toEqual([['a'], ['huge'], ['c']]);
  });
});

describe('till totals on an uploaded order (FRONTEND_TICKET_OFFLINE_21 #8)', () => {
  // A dine-in bill with a parcel item, 10% off the bill, service 10%, packing per parcel item.
  const totals = computeTotals(
    [
      {
        productId: 'p1',
        unitPrice: { amount: 10000, currency: 'LKR' },
        quantity: 1,
        taxMode: 'INCLUSIVE',
        serviceCharge: true,
      },
      {
        productId: 'p2',
        unitPrice: { amount: 5000, currency: 'LKR' },
        quantity: 2,
        taxMode: 'INCLUSIVE',
        serviceCharge: true,
        serviceType: 'TAKEAWAY',
      },
    ],
    { serviceChargeBps: 1000, taxRateBps: 0, parcelPacking: { amount: 2500, label: 'Packaging' } },
    'LKR',
    [
      {
        id: 'adj_bill',
        kind: 'DISCOUNT',
        scope: 'ORDER',
        mode: 'PERCENT',
        value: 1000,
        label: '10% off',
      },
    ],
  );

  it('sends the bill figures in the server layout, as plain minor units', () => {
    expect(tillTotals(totals)).toEqual({
      subtotal: 20000,
      lineDiscounts: 0,
      billDiscounts: [{ adjustmentId: 'adj_bill', label: '10% off', amount: 2000 }],
      discountTotal: 2000,
      serviceCharge: 900,
      serviceChargeBps: 1000,
      // The packing row has no adjustment on the server either.
      charges: [{ code: 'PACKAGING', label: 'Packaging', amount: 5000 }],
      tax: 0,
      total: 23900,
      itemCount: 3,
    });
  });

  it('goes with the order record; nothing without totals', () => {
    const order = {
      id: 'ord_01M9CEXK25XFGRN9JATPXP4JDD',
      type: 'DINE_IN',
      status: 'PAID',
      number: 'MAIN-94-000001',
      createdAt: '2026-12-09T04:00:00.000Z',
      lines: [],
      adjustments: [],
      payments: [],
      totals,
    };
    const rec = (o: unknown) =>
      ok({
        ...base,
        id: order.id,
        kind: 'order',
        data: {
          order: o,
          baseVersion: null,
          catalogVersion: 'v1',
          kots: [],
          approvals: [],
          shiftId: null,
        },
      }).find((r) => r.kind === 'order');
    expect(rec(order)?.data.totals).toMatchObject({ total: 23900, serviceCharge: 900 });
    expect(rec({ ...order, totals: undefined })?.data).not.toHaveProperty('totals');
    expect(tillTotals(undefined)).toBeUndefined();
  });
});
