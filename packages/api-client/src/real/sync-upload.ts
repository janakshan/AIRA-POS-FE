import type {
  OfflineOrderRecord,
  OfflineReturnRecord,
  Order,
  Payment,
  UploadRecord,
  VerifiedOffline,
} from '@rbp/types';
import { PARCEL_PACKING_ID } from '@rbp/utils';

/**
 * The till's records in the layout of the server's record writers (pos_backend OFFLINE-11,
 * `src/modules/sync/upload/*-writers.ts`). The till keeps its own shapes (the screens' types);
 * only the upload is translated here.
 */

type Data = Record<string, unknown>;

export interface ServerRecord {
  kind: string;
  id: string;
  createdAt: string;
  actor?: { employeeId?: string; name?: string };
  data: Data;
}

/** One till record becomes one or more server records (an order and the returns made on it). */
export type Translated =
  { records: ServerRecord[] } | { refuse: { code: string; message: string } };

/** Drop empty values: the server reads `undefined` and `null` alike, but not as text. */
function clean<T extends Data>(o: T): T {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''),
  ) as T;
}

/**
 * An offline approval as the server takes it. The `action` is left out: the server knows which
 * action each place needs, and the till's names differ from the server's for some.
 */
function approval(v: VerifiedOffline | null | undefined): Data | undefined {
  if (!v) return undefined;
  return clean({
    employeeId: v.employeeId,
    employeeName: v.employeeName,
    at: v.at,
    reasonCode: v.reasonCode,
    reasonComment: v.reasonComment,
  });
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * A stable id for a child the till never gave one (return lines, refunds): the parent's ULID with
 * its last two characters standing for the child's place. The same record always gives the same
 * ids, so sending it again is a duplicate, never a conflict.
 */
export function childId(prefix: string, parentId: string, index: number): string {
  const ulid = parentId.slice(parentId.indexOf('_') + 1);
  const n = index + 1;
  return `${prefix}_${ulid.slice(0, 24)}${CROCKFORD[(n >> 5) & 31]}${CROCKFORD[n & 31]}`;
}

const payment = (p: Payment): Data =>
  clean({
    id: p.id,
    method: p.method,
    amount: p.amount.amount,
    tenderedAmount: p.tendered?.amount,
    changeAmount: p.change?.amount,
    reference: p.reference,
    occurredAt: p.occurredAt ?? p.createdAt,
    shiftId: p.shiftId,
  });

/** `line:<lineId>:<quantity>[:<disposition>]` (engine.cancelItem). */
function cancelItemEvent(subject: string, v: VerifiedOffline): Data | null {
  const m = /^line:([^:]+):(\d+)(?::([A-Z_]+))?$/.exec(subject);
  if (!m) return null;
  return clean({
    type: 'CANCEL_ITEM',
    at: v.at,
    lineId: m[1],
    quantity: Number(m[2]),
    disposition: m[3],
    reasonCode: v.reasonCode,
    reasonComment: v.reasonComment,
    verifiedOffline: approval(v),
  });
}

/**
 * FRONTEND_TICKET_OFFLINE_21 #8: the till's totals, in the server's `OrderTotals` layout (plain
 * minor units; `adjustmentId` on rows that come from an adjustment). The server recomputes the
 * order; when its total differs it raises PRICE_DIFFERS and keeps these (what the customer paid
 * offline). Every field sent replaces the server's in the saved totals, so only the bill figures
 * go: the server keeps its own lines and paid / due amounts.
 */
export function tillTotals(totals: Order['totals'] | undefined): Data | undefined {
  if (!totals) return undefined;
  const adjustmentId = (id: string, code?: string) =>
    id && id !== code && id !== PARCEL_PACKING_ID ? id : undefined;
  return {
    subtotal: totals.subtotal.amount,
    lineDiscounts: totals.lineDiscounts.amount,
    billDiscounts: totals.billDiscounts.map((d) =>
      clean({ adjustmentId: adjustmentId(d.id), label: d.label, amount: d.amount.amount }),
    ),
    discountTotal: totals.discountTotal.amount,
    serviceCharge: totals.serviceCharge.amount,
    serviceChargeBps: totals.serviceChargeBps,
    charges: totals.charges.map((c) =>
      clean({
        adjustmentId: adjustmentId(c.id, c.code),
        code: c.code,
        label: c.label,
        amount: c.amount.amount,
      }),
    ),
    tax: totals.tax.amount,
    total: totals.total.amount,
    itemCount: totals.itemCount,
  };
}

export function orderData(rec: OfflineOrderRecord): Data {
  const o = rec.order;
  const approvalFor = (subject: string) =>
    [...rec.approvals].reverse().find((a) => a.subject === subject)?.verifiedOffline;

  const events: Data[] = [];
  if (o.billPrintedAt) events.push({ type: 'BILL_PRINTED', at: o.billPrintedAt });
  for (const a of rec.approvals) {
    const e = a.subject.startsWith('line:') ? cancelItemEvent(a.subject, a.verifiedOffline) : null;
    if (e) events.push(e);
  }
  if (o.status === 'CANCELLED' && !o.mergedIntoOrderId) {
    const v = approvalFor('cancel');
    events.push(
      clean({
        type: 'CANCEL',
        at: o.cancellation?.at ?? v?.at ?? o.createdAt,
        reasonCode: o.cancellation?.reason.code,
        reasonComment: o.cancellation?.reason.comment,
        verifiedOffline: approval(v),
      }),
    );
  }
  if (o.status === 'VOIDED') {
    const v = approvalFor('void');
    events.push(
      clean({
        type: 'VOID',
        at: o.cancellation?.at ?? v?.at ?? o.createdAt,
        reasonCode: o.cancellation?.reason.code,
        reasonComment: o.cancellation?.reason.comment,
        verifiedOffline: approval(v),
        // No refunds listed: the server gives back every captured sale payment, as the till did.
      }),
    );
  }

  return clean({
    type: o.type,
    status: o.status,
    number: o.number,
    createdAt: o.createdAt,
    paidAt: o.paidAt,
    heldAt: o.heldAt,
    holdLabel: o.holdLabel,
    tableId: o.table?.id,
    customerId: o.customer?.id,
    delivery: o.delivery
      ? clean({
          address: o.delivery.address,
          phone: o.delivery.phone,
          instructions: o.delivery.instructions,
        })
      : undefined,
    baseVersion: rec.baseVersion,
    catalogVersion: rec.catalogVersion,
    totals: tillTotals(o.totals),
    mergedIntoOrderId: o.mergedIntoOrderId,
    splitFromOrderId: o.splitFromOrderId,
    lines: o.lines.map((l) => {
      const common = {
        id: l.id,
        quantity: l.quantity,
        cancelledQuantity: l.cancelledQuantity,
        sentQuantity: l.sentQuantity,
        note: l.note,
        serviceType: l.serviceType,
      };
      return l.openItem
        ? clean({
            ...common,
            openItem: clean({
              name: l.name,
              unitPrice: l.unitPrice.amount,
              taxMode: l.taxMode,
              serviceCharge: l.serviceCharge,
              stationId: l.stationId,
            }),
          })
        : clean({
            ...common,
            productId: l.productId,
            name: l.name,
            unitPrice: l.unitPrice.amount,
            taxMode: l.taxMode,
            serviceCharge: l.serviceCharge,
          });
    }),
    adjustments: o.adjustments.map((a) =>
      clean({
        id: a.id,
        kind: a.kind,
        scope: a.scope,
        productId: a.productId,
        mode: a.mode,
        value: a.value,
        label: a.label,
        promotionCode: a.promotionCode,
        chargeCode: a.chargeCode,
        previousValue: a.previousValue,
        status: a.status,
        reasonCode: a.reason?.code,
        reasonComment: a.reason?.comment,
        createdAt: a.createdAt,
        verifiedOffline: approval((a as { verifiedOffline?: VerifiedOffline }).verifiedOffline),
      }),
    ),
    // Money taken on the till; refunds travel with the void or the return.
    payments: o.payments.filter((p) => p.kind === 'SALE').map(payment),
    kots: rec.kots.map((k) =>
      clean({
        id: k.id,
        number: k.number,
        kind: k.kind,
        stationId: k.stationId,
        stationName: k.stationName,
        createdAt: k.createdAt,
        printedAt: k.printedAt,
        items: k.items.map((i, n) =>
          clean({
            id: i.id ?? childId('ki', k.id, n),
            lineId: i.lineId,
            quantity: i.quantity,
            note: i.note,
            disposition: i.disposition,
            parcel: i.parcel,
          }),
        ),
      }),
    ),
    events,
  });
}

/**
 * Returns made offline live inside their order on the till (engine.createReturn: the return, a
 * REFUND payment and the approval `return:<id>[:no-restock]`). The server takes each as its own
 * record, after the order.
 */
export function offlineReturns(
  rec: OfflineOrderRecord,
): { record: OfflineReturnRecord; at: string }[] {
  const o: Order = rec.order;
  const used = new Set<string>();
  const out: { record: OfflineReturnRecord; at: string }[] = [];
  for (const a of rec.approvals) {
    const m = /^return:([^:]+)(:no-restock)?$/.exec(a.subject);
    const ret = m && o.returns.find((x) => x.id === m[1]);
    if (!m || !ret) continue;
    const refund = o.payments.find(
      (p) =>
        p.kind === 'REFUND' &&
        !used.has(p.id) &&
        p.method === ret.refundMethod &&
        p.amount.amount === ret.amount.amount,
    );
    if (refund) used.add(refund.id);
    out.push({
      at: ret.createdAt,
      record: {
        orderId: o.id,
        returnId: ret.id,
        number: ret.number,
        lines: ret.lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity })),
        refundMethod: ret.refundMethod,
        amount: ret.amount.amount,
        restock: !m[2],
        verifiedOffline: a.verifiedOffline,
        shiftId: refund?.shiftId ?? rec.shiftId,
      },
    });
  }
  return out;
}

export function returnData(r: OfflineReturnRecord, createdAt: string): Data {
  return clean({
    orderId: r.orderId,
    number: r.number,
    createdAt,
    restock: r.restock,
    amount: r.amount,
    reasonCode: r.verifiedOffline.reasonCode,
    verifiedOffline: approval(r.verifiedOffline),
    lines: r.lines.map((l, i) => ({
      id: childId('rtl', r.returnId, i),
      lineId: l.lineId,
      quantity: l.quantity,
    })),
    refunds: [
      clean({
        id: childId('pay', r.returnId, 0),
        method: r.refundMethod,
        amount: r.amount,
        occurredAt: createdAt,
        shiftId: r.shiftId,
      }),
    ],
  });
}

/** One till record → what the server's upload takes (or why it can't be sent). */
export function toServerRecords(rec: UploadRecord): Translated {
  const one = toServerRecord(rec);
  if ('refuse' in one) return one;
  if (rec.kind !== 'order') return { records: [one.record] };
  return {
    records: [
      one.record,
      ...offlineReturns(rec.data).map(({ record, at }) => ({
        kind: 'return',
        id: record.returnId,
        createdAt: at,
        ...(one.record.actor ? { actor: one.record.actor } : {}),
        data: returnData(record, at),
      })),
    ],
  };
}

function toServerRecord(
  rec: UploadRecord,
): { record: ServerRecord } | { refuse: { code: string; message: string } } {
  const base = {
    kind: rec.kind as string,
    id: rec.id,
    createdAt: rec.createdAt,
    actor: clean({ employeeId: rec.actor.employeeId ?? undefined, name: rec.actor.name }),
  };
  switch (rec.kind) {
    case 'shiftOpen': {
      const s = rec.data.shift;
      // Opening with one's own PIN is not an approval: no verifiedOffline (as online).
      return {
        record: {
          ...base,
          data: clean({
            openedAt: s.openedAt,
            openingFloat: s.openingFloat.amount,
            openedByEmployeeId: s.openedBy.employeeId,
            number: s.number,
          }),
        },
      };
    }
    case 'cashEvent':
      return {
        record: {
          ...base,
          data: clean({
            shiftId: rec.data.shiftId,
            type: rec.data.type,
            amount: rec.data.amount,
            note: rec.data.note,
            at: rec.createdAt,
            verifiedOffline: approval(rec.data.verifiedOffline),
          }),
        },
      };
    case 'shiftClose':
      // The server keys a shift's close by the shift's own id.
      return {
        record: {
          ...base,
          id: rec.data.shiftId,
          data: clean({
            closedAt: rec.createdAt,
            countedCash: rec.data.countedCash,
            closedByEmployeeId: rec.data.verifiedOffline.employeeId,
            note: rec.data.note,
            // What the till printed at its close; the day-end compares each with its final
            // figure (OFFLINE-17 X1). No `net`: the till doesn't see the shift's online sales,
            // so a net of its own would only show a false difference.
            tillTotals: clean({
              expectedCash: rec.data.expectedCash,
              cashSales: rec.data.cashSales,
              cashRefunds: rec.data.cashRefunds,
            }),
          }),
        },
      };
    case 'customer': {
      const c = rec.data.customer;
      return {
        record: {
          ...base,
          data: clean({
            name: c.name,
            type: c.type,
            phones: c.phones.map((p) =>
              clean({ number: p.number, label: p.label, primary: p.primary }),
            ),
            address: c.address,
            deliveryAddress: c.deliveryAddress,
            notes: c.notes,
          }),
        },
      };
    }
    case 'customerPayment':
      return {
        record: {
          ...base,
          data: clean({
            customerId: rec.data.customerId,
            number: rec.data.number,
            method: rec.data.method,
            amount: rec.data.amount,
            reference: rec.data.reference,
            occurredAt: rec.createdAt,
            shiftId: rec.data.shiftId,
          }),
        },
      };
    case 'order':
      return { record: { ...base, data: orderData(rec.data) } };
    case 'return':
      // The server keys a return by the return's id.
      return {
        record: { ...base, id: rec.data.returnId, data: returnData(rec.data, rec.createdAt) },
      };
    case 'drawerOpen': {
      // OFFLINE-16: the server's `drawerEvent`, id `cde_<ULID>`. The till names it `drw_<ULID>`
      // (records already waiting keep that name), so the same ULID is sent under the server's
      // prefix: sending it again stays a duplicate.
      const v = rec.data.verifiedOffline;
      const id = `cde_${rec.id.slice(rec.id.indexOf('_') + 1)}`;
      return {
        record: {
          ...base,
          kind: 'drawerEvent',
          id,
          data: clean({
            shiftId: rec.data.shiftId,
            at: v.at,
            reasonCode: v.reasonCode,
            reasonComment: v.reasonComment,
            verifiedOffline: approval(v),
          }),
        },
      };
    }
  }
}
