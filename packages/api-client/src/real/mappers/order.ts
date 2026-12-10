import type {
  ChargeType,
  DeliveryStatus,
  Location,
  MeResponse,
  Order,
  OrderLine,
  OrderReturn,
  OrderTotals,
  Payment,
  PosSettings,
  Receipt,
  SaleAdjustment,
} from '@rbp/types';
import { voidReturns } from '@rbp/utils';
import { iso, money, type Row } from '../http';

/** The backend stores totals as plain minor-unit numbers keyed by line id. */
export function toTotals(
  raw: Row,
  lines: OrderLine[],
  currency: string,
  totalAmount?: number,
): OrderTotals {
  const t = raw ?? {};
  const m = (amount: number | undefined) => money(amount, currency);
  const lineTotals: Row[] = t.lines ?? [];
  // Since 2026-11-28 the server works totals out like the till (utils/pos-totals) and sends
  // the item/bill discount split; older rows only have per-line discounts.
  const lineDiscounts =
    t.lineDiscounts ?? lineTotals.reduce((sum, l) => sum + (l.discount ?? 0), 0);
  const productOf = new Map(lines.map((l) => [l.id, l]));
  const subtotal = lineTotals.reduce((sum, l) => sum + (l.gross ?? 0), 0);
  return {
    subtotal: m(lineTotals.length ? subtotal : t.subtotal),
    lineDiscounts: m(lineDiscounts),
    billDiscounts: (t.billDiscounts ?? []).map((d: Row) => ({
      id: d.adjustmentId,
      label: d.label,
      amount: m(d.amount),
    })),
    discountTotal: m(t.discountTotal),
    serviceCharge: m(t.serviceCharge),
    serviceChargeBps: t.serviceChargeBps ?? 0,
    serviceOverridden: !!t.serviceOverridden,
    charges: (t.charges ?? []).map((c: Row) => ({
      id: c.adjustmentId ?? c.code,
      code: c.code,
      label: c.label,
      amount: m(c.amount),
    })),
    tax: m(t.tax),
    total: m(t.total ?? totalAmount),
    // Paid / due / change as the server keeps them (pos_backend 63c3ce3).
    ...(typeof t.amountPaid === 'number' ? { amountPaid: m(t.amountPaid) } : {}),
    ...(typeof t.amountDue === 'number' ? { amountDue: m(t.amountDue) } : {}),
    ...(typeof t.changeAmount === 'number' ? { changeAmount: m(t.changeAmount) } : {}),
    // List rows carry no lines, only the server's count (totals.itemCount / row.itemCount).
    itemCount:
      lines.length > 0 ? lines.reduce((sum, l) => sum + l.quantity, 0) : Number(t.itemCount ?? 0),
    lines: lineTotals.map((l) => {
      const line = productOf.get(l.lineId);
      return {
        productId: l.productId ?? line?.productId,
        // A price change (PRICE adjustment) shows here, not on the order line.
        unitPrice: l.unitPrice != null ? m(l.unitPrice) : (line?.unitPrice ?? m(0)),
        gross: m(l.gross),
        discount: m(l.discount),
        net: m(l.net),
      };
    }),
  };
}

export function toOrderLine(row: Row, currency: string): OrderLine {
  return {
    id: row.id,
    productId: row.productId ?? null,
    // A-418 (BACKEND_TICKET_OFFLINE_05): a line with no product, name and price typed at the till.
    ...(row.openItem ? { openItem: true as const } : {}),
    // An open item's kitchen station (OFFLINE-05); products route by their own.
    ...(row.openItem && row.stationId ? { stationId: row.stationId as string } : {}),
    code: row.code,
    name: row.name,
    nameTranslations: row.nameTranslations ?? {},
    quantity: row.quantity,
    cancelledQuantity: row.cancelledQuantity ?? 0,
    returnedQuantity: row.returnedQuantity ?? 0,
    sentQuantity: row.sentQuantity ?? 0,
    ...(row.note ? { note: row.note } : {}),
    unitPrice: money(row.unitPriceAmount, currency),
    taxMode: row.taxMode,
    serviceCharge: !!row.serviceCharge,
    // A-407 (BACKEND_TICKET_PARCEL_LINES): null on the server = the order's type.
    ...(row.serviceType === 'TAKEAWAY' ? { serviceType: 'TAKEAWAY' as const } : {}),
  };
}

export function toPayment(row: Row, currency: string): Payment {
  // Saved by the server since 63c3ce3; older payments only have what was tendered.
  const change =
    row.changeAmount ??
    (row.tenderedAmount != null && row.tenderedAmount > row.amount
      ? row.tenderedAmount - row.amount
      : null);
  return {
    id: row.id,
    method: row.method,
    amount: money(row.amount, currency),
    ...(row.tenderedAmount != null ? { tendered: money(row.tenderedAmount, currency) } : {}),
    ...(change ? { change: money(change, currency) } : {}),
    ...(row.reference ? { reference: row.reference } : {}),
    status: row.status,
    kind: row.kind,
    createdAt: iso(row.createdAt),
    createdBy: row.createdByName ?? '',
  };
}

/** A charge type the location offers (GET /pos-config/charge-types/{locationId}). */
export function toChargeType(row: Row): ChargeType {
  return {
    code: row.code,
    name: row.name,
    mode: row.mode,
    defaultValue: row.defaultValue ?? null,
    automatic: !!row.automatic,
    ...(typeof row.perParcel === 'boolean' ? { perParcel: row.perParcel } : {}),
  };
}

/**
 * A-407: packing per takeaway item on a dine-in bill, from the location's Packaging charge
 * (`perParcel`, once the server has it: docs/qa/done/BACKEND_TICKET_PARCEL_LINES.md).
 */
export function toParcelPacking(rows: Row[]): PosSettings['parcelPacking'] {
  const row = rows.find(
    (r) => r.code === 'PACKAGING' && r.mode === 'FIXED' && r.offered !== false && r.perParcel,
  );
  return row?.defaultValue ? { amount: row.defaultValue, label: row.name } : null;
}

export function toAdjustment(row: Row): SaleAdjustment {
  return {
    id: row.id,
    kind: row.kind,
    scope: row.scope,
    ...(row.productId ? { productId: row.productId } : {}),
    mode: row.mode,
    value: row.value,
    ...(row.promotionCode ? { promotionCode: row.promotionCode } : {}),
    ...(row.chargeCode ? { chargeCode: row.chargeCode } : {}),
    label: row.label,
    ...(row.previousValue != null ? { previousValue: row.previousValue } : {}),
    status: row.status,
    reason: row.reasonCode
      ? {
          code: row.reasonCode,
          label: row.reasonLabel ?? row.reasonCode,
          ...(row.reasonComment ? { comment: row.reasonComment } : {}),
        }
      : null,
    approvedBy: row.approvedById
      ? { id: row.approvedById, fullName: row.approvedByName ?? '' }
      : null,
    createdBy: row.createdByName ?? '',
    createdAt: iso(row.createdAt),
    locationId: row.locationId,
    deviceId: row.deviceId ?? null,
  };
}

/** A backend order row (any of its include shapes) as the frontend's Order. */
export function toOrder(row: Row): Order {
  const currency: string = row.currency ?? 'LKR';
  // GET sorts lines and drops removed ones; a write's answer (POST /orders) does neither.
  const lines: OrderLine[] = (row.lines ?? [])
    .filter((l: Row) => l.quantity > 0)
    .sort((a: Row, b: Row) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map((l: Row) => toOrderLine(l, currency));
  const delivery = row.delivery as Row | null | undefined;
  return {
    id: row.id,
    number: row.number,
    ...(typeof row.version === 'number' ? { version: row.version } : {}),
    type: row.type,
    status: row.status,
    table: row.tableId ? { id: row.tableId, name: row.tableName ?? '' } : null,
    delivery: delivery
      ? {
          address: delivery.address,
          phone: delivery.phone,
          ...(delivery.instructions ? { instructions: delivery.instructions } : {}),
          status: delivery.status as DeliveryStatus,
          ...(delivery.riderId ? { riderId: delivery.riderId } : {}),
          ...(delivery.riderName ? { riderName: delivery.riderName } : {}),
          ...(delivery.assignedAt ? { assignedAt: iso(delivery.assignedAt) } : {}),
          ...(delivery.history
            ? {
                history: delivery.history.map((h: Row) => ({
                  status: h.status,
                  at: iso(h.at),
                  by: h.byName ?? '',
                })),
              }
            : {}),
        }
      : null,
    ...(row.billPrintedAt ? { billPrintedAt: iso(row.billPrintedAt) } : {}),
    locationId: row.locationId,
    deviceId: row.deviceId ?? null,
    openedByDeviceId: row.openedByDeviceId ?? null,
    customer: row.customerId
      ? { id: row.customerId, name: row.customerName ?? '', phone: row.customerPhone ?? null }
      : null,
    lines,
    // Removed ones stay on the server's order as VOIDED; the order shows what applies.
    adjustments: (row.adjustments ?? [])
      .filter((a: Row) => a.status !== 'VOIDED')
      .map(toAdjustment),
    totals: toTotals(row.totals, lines, currency, row.totalAmount),
    payments: (row.payments ?? []).map((x: Row) => toPayment(x, currency)),
    // BACKEND_TICKET_OFFLINE_07: `GET /orders/:id` lists the returns, oldest first, once shipped.
    returns: Array.isArray(row.returns)
      ? row.returns.map((r: Row) => toOrderReturn(r, currency))
      : [],
    ...(row.mergedIntoOrderId ? { mergedIntoOrderId: row.mergedIntoOrderId } : {}),
    ...(row.splitFromOrderId ? { splitFromOrderId: row.splitFromOrderId } : {}),
    ...(row.holdLabel ? { holdLabel: row.holdLabel } : {}),
    createdBy: row.createdByName ?? '',
    createdAt: iso(row.createdAt),
    ...(row.heldAt ? { heldAt: iso(row.heldAt) } : {}),
    ...(row.paidAt ? { paidAt: iso(row.paidAt) } : {}),
    ...(row.cancellationAt
      ? {
          cancellation: {
            reason: {
              code: row.cancellationReasonCode ?? '',
              label: row.cancellationReasonLabel ?? '',
              ...(row.cancellationReasonComment ? { comment: row.cancellationReasonComment } : {}),
            },
            approvedBy: {
              id: row.cancellationApprovedById ?? '',
              fullName: row.cancellationApprovedByName ?? '',
            },
            at: iso(row.cancellationAt),
          },
        }
      : {}),
  };
}

export function toOrderReturn(row: Row, currency: string): OrderReturn {
  return {
    id: row.id,
    number: row.number,
    lines: (row.lines ?? []).map((l: Row) => ({
      lineId: l.lineId,
      productId: l.productId,
      name: l.name,
      quantity: l.quantity,
      amount: money(l.amount * l.quantity, currency),
    })),
    amount: money(row.amount, currency),
    refundMethod: row.refundMethod,
    approval: {
      reason: {
        code: row.approvalReasonCode,
        label: row.approvalReasonLabel ?? row.approvalReasonCode,
        ...(row.approvalReasonComment ? { comment: row.approvalReasonComment } : {}),
      },
      approvedBy: { id: row.approvedByEmployeeId, fullName: row.approvedByName ?? '' },
      at: iso(row.approvedAt ?? row.createdAt),
    },
    createdAt: iso(row.createdAt),
    createdBy: row.createdByName ?? '',
  };
}

/**
 * What is still owed: the server's `totals.amountDue` (pos_backend 63c3ce3), else total less
 * captured sale payments, plus refunds.
 */
export function amountDue(order: Order) {
  if (order.totals.amountDue) return order.totals.amountDue.amount;
  const paid = order.payments.reduce((sum, x) => {
    if (x.status !== 'CAPTURED') return sum;
    return x.kind === 'SALE' ? sum + x.amount.amount : sum - x.amount.amount;
  }, 0);
  return Math.max(0, order.totals.total.amount - paid);
}

const METHOD_LABEL: Record<string, string> = {
  CASH: 'Cash',
  CARD: 'Card',
  BANK_TRANSFER: 'Bank transfer',
  CREDIT: 'Credit sale',
};

/** POS-009 receipt, built here because the backend has no preview (BE-GAP B13). */
export function toReceipt(
  order: Order,
  receiptPrints: number,
  me: MeResponse | null,
  settings: PosSettings | null,
  deviceName: string | null,
): Receipt {
  const t = order.totals;
  const location: Location | undefined =
    me?.locations.find((l) => l.id === order.locationId) ?? me?.currentLocation ?? undefined;
  const tenant = me?.tenant;
  // Change across the bill's cash payments (A-417: a split bill can have more than one).
  const changeBack = order.payments
    .filter((x) => x.kind === 'SALE')
    .reduce((sum, x) => sum + (x.change?.amount ?? 0), 0);
  const change = changeBack > 0 ? money(changeBack, order.totals.total.currency) : undefined;
  return {
    copy:
      order.status === 'OPEN' || order.status === 'HELD'
        ? 'BILL'
        : receiptPrints > 0
          ? 'REPRINT'
          : 'ORIGINAL',
    orderType: order.type,
    table: order.table?.name ?? null,
    kind: 'SALE',
    business: {
      name: tenant?.name ?? '',
      logoText: tenant?.branding?.logoText ?? '',
      ...(tenant?.tagline ? { tagline: tenant.tagline } : {}),
      ...(tenant?.phone ? { phone: tenant.phone } : {}),
      ...(tenant?.taxRegNo ? { taxRegNo: tenant.taxRegNo } : {}),
    },
    location: {
      name: location?.name ?? '',
      address: location?.address ?? '',
      showName: tenant?.receiptShowsLocation ?? false,
    },
    number: order.number,
    at: order.paidAt ?? order.createdAt,
    cashier: order.createdBy,
    device: deviceName,
    customer: order.customer ? { name: order.customer.name, phone: order.customer.phone } : null,
    lines: order.lines.map((l) => ({
      name: l.name,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      total: money(l.unitPrice.amount * l.quantity, l.unitPrice.currency),
      ...(l.note ? { note: l.note } : {}),
      ...(l.serviceType === 'TAKEAWAY' ? { parcel: true } : {}),
    })),
    rows: [
      { label: 'Subtotal', amount: t.subtotal, kind: 'default', code: 'SUBTOTAL' },
      ...(t.discountTotal.amount > 0
        ? [{ label: 'Discounts', amount: t.discountTotal, kind: 'discount' as const }]
        : []),
      ...(t.serviceCharge.amount > 0
        ? [
            {
              label: 'Service charge',
              amount: t.serviceCharge,
              kind: 'charge' as const,
              code: 'SERVICE' as const,
              ...(settings ? { rateBps: settings.serviceChargeBps } : {}),
            },
          ]
        : []),
      ...t.charges.map((c) => ({ label: c.label, amount: c.amount, kind: 'charge' as const })),
      ...(t.tax.amount > 0
        ? [
            {
              label: settings?.taxLabel ?? 'Tax',
              amount: t.tax,
              kind: 'charge' as const,
              code: 'TAX' as const,
              ...(settings ? { rateBps: settings.taxRateBps } : {}),
            },
          ]
        : []),
    ],
    total: t.total,
    payments: order.payments
      .filter((x) => x.kind === 'SALE')
      .map((x) => ({
        label:
          x.method === 'CASH' && x.tendered
            ? 'Cash tendered'
            : (METHOD_LABEL[x.method] ?? x.method),
        amount: x.tendered ?? x.amount,
        method: x.method,
        ...(x.method === 'CASH' && x.tendered ? { tendered: true } : {}),
        ...(x.reference ? { reference: x.reference } : {}),
      })),
    ...(change ? { change } : {}),
    // The server's void writes a REFUND row per sale payment (824da54).
    ...(order.status === 'VOIDED' ? { returned: voidReturns(order) } : {}),
    status: order.status,
    footer: settings?.receiptFooter ?? '',
  };
}

/**
 * A-420 (BACKEND_TICKET_OFFLINE_07): the refund slip of one return, built here like the sale
 * receipt. `receiptPrints` is the return's own count (`OrderReturn.receiptPrints`).
 */
export function toReturnReceipt(
  order: Order,
  ret: OrderReturn,
  receiptPrints: number,
  me: MeResponse | null,
  settings: PosSettings | null,
  deviceName: string | null,
): Receipt {
  // The sale's header (business, location, cashier, customer); not its change or void lines.
  const {
    change: _change,
    returned: _returned,
    ...sale
  } = toReceipt(order, 0, me, settings, deviceName);
  return {
    ...sale,
    copy: receiptPrints > 0 ? 'REPRINT' : 'ORIGINAL',
    kind: 'RETURN',
    number: ret.number,
    originalNumber: order.number,
    at: ret.createdAt,
    lines: ret.lines.map((l) => ({
      name: l.name,
      quantity: l.quantity,
      unitPrice: money(Math.round(l.amount.amount / Math.max(1, l.quantity)), l.amount.currency),
      total: l.amount,
    })),
    rows: [],
    total: ret.amount,
    payments: [
      {
        label: `Refund · ${METHOD_LABEL[ret.refundMethod] ?? ret.refundMethod}`,
        amount: ret.amount,
        method: ret.refundMethod,
        refund: true,
      },
    ],
  } satisfies Receipt;
}
