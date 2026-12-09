import type {
  BusinessSettings,
  CashShift,
  Customer,
  CustomerListResponse,
  EmployeeSummary,
  KitchenStation,
  LocationProduct,
  MeResponse,
  NumberScope,
  OfflineEmployee,
  Order,
  Paginated,
  PaymentMethodSetting,
  PosSettings,
  QuickPadLayout,
  Reason,
  RestaurantTable,
  SyncIssue,
  SyncIssueRef,
  SyncSnapshot,
  SyncUploadRequest,
  TillStatus,
  UploadRecord,
  UploadResult,
  CategoryTreeNode,
  ChargeType,
  Promotion,
} from '@rbp/types';
import { newId, nowIso } from '@rbp/utils';
import { getResponse, http, HttpResponse, type RequestHandler } from 'msw';
import { employeePermissions } from '../audit';
import { type MockContext, requirePermission, resolveContext } from '../context';
import { db } from '../db';
import { API, handle, MockHttpError, paginate } from '../http';

/**
 * Offline selling (docs/OFFLINE_MASTER_PLAN.md, BACKEND_TICKET_OFFLINE_08…12). The server has
 * no /sync module yet, so the mock answers it for the till's own tests and the demo. The
 * snapshot is put together from the mock's own endpoints (same answers the till gets online);
 * the changes feed always asks for a new snapshot; uploads are saved as they come, with the
 * issues the server would flag for an owner to review.
 */

const SCHEMA_VERSION = 1;

/** The answer of another mock endpoint, with this request's headers. */
async function sub<T>(
  handlers: () => RequestHandler[],
  request: Request,
  path: string,
  fallback: T,
): Promise<T> {
  const res = await getResponse(
    handlers(),
    new Request(new URL(`${API}${path}`, request.url), { headers: request.headers }),
  );
  if (!res || !res.ok) return fallback;
  return (await res.json()) as T;
}

const SCOPE_PREFIX: Record<NumberScope, string> = {
  ORDER: '',
  KOT: 'KOT-',
  RETURN: 'RTN-',
  CUSTOMER_PAYMENT: 'PAY-',
  CASH_SHIFT: 'SFT-',
};

/** Key of a till's number series (orders.ts `nextNumber` with per-till numbering). */
export const tillSequenceKey = (locationId: string, tillCode: string, scope: NumberScope) =>
  `${locationId}:${tillCode}:${SCOPE_PREFIX[scope]}`;

function requireOfflineTill(ctx: MockContext) {
  const tenant = db.get().tenants.find((t) => t.id === ctx.me.tenant.id);
  const device = db.get().devices.find((d) => d.id === ctx.me.device?.id);
  if (!tenant?.offlineSelling || !device?.offlineTill || !device.tillCode) {
    throw new MockHttpError(
      'OFFLINE_NOT_ALLOWED',
      403,
      'Offline selling is off, or this device is not an offline till',
    );
  }
  return { device, tillCode: device.tillCode };
}

function offlineEmployees(ctx: MockContext): OfflineEmployee[] {
  return db
    .get()
    .employees.filter((e) => e.tenantId === ctx.me.tenant.id)
    .map((e) => ({
      id: e.id,
      code: e.code,
      fullName: e.fullName,
      jobTitle: e.jobTitle,
      isActive: e.isActive,
      locationIds: e.locationIds,
      permissions: [...employeePermissions(ctx.me.tenant.id, e.id)],
      // Mock mode: the PIN itself (the server sends a slow argon2id hash, OFFLINE_09).
      offlinePinCheck: e.pin ? `mock$${e.pin}` : null,
    }));
}

async function snapshot(
  handlers: () => RequestHandler[],
  request: Request,
  ctx: MockContext,
  tillCode: string,
): Promise<SyncSnapshot> {
  const get = <T>(path: string, fallback: T) => sub(handlers, request, path, fallback);
  const location = ctx.me.currentLocation!;
  const device = ctx.me.device!;
  const orders = async (status: string) =>
    (await get<Paginated<Order>>(`/orders?status=${status}&pageSize=500`, { items: [] } as never))
      .items;
  const customers: Customer[] = [];
  for (let page = 1; page < 200; page++) {
    const res = await get<CustomerListResponse | null>(
      `/customers?pageSize=100&page=${page}`,
      null,
    );
    if (!res) break;
    customers.push(...res.items);
    if (customers.length >= res.total || !res.items.length) break;
  }
  const seq = db.get().orderSequences;
  const lastNumbers = Object.fromEntries(
    (Object.keys(SCOPE_PREFIX) as NumberScope[]).map((s) => [
      s,
      seq[tillSequenceKey(location.id, tillCode, s)] ?? 0,
    ]),
  ) as Record<NumberScope, number>;
  return {
    schemaVersion: SCHEMA_VERSION,
    cursor: String(Date.now()),
    generatedAt: nowIso(),
    catalogVersion: `cat-${db.get().version}-${db.get().products.length}`,
    me: await get<MeResponse>('/me', ctx.me),
    till: { deviceId: device.id, tillCode, offlineTill: true, lastNumbers },
    locationProducts: await get<LocationProduct[]>('/location-products', []),
    categoryTree: await get<CategoryTreeNode[]>('/categories?tree=true&active=true', []),
    quickPad: await get<QuickPadLayout | null>(
      `/quick-pad-layout?locationId=${location.id}&deviceId=${device.id}`,
      null,
    ),
    kitchenStations: await get<KitchenStation[]>(`/kitchen-stations?locationId=${location.id}`, []),
    tables: await get<RestaurantTable[]>('/tables', []),
    posSettings: await get<PosSettings>('/pos-settings', null as never),
    paymentMethods: await get<PaymentMethodSetting[]>('/payment-methods', []),
    chargeTypes: await get<ChargeType[]>('/charge-types', []),
    promotions: await get<Promotion[]>('/promotions', []),
    reasons: await get<Reason[]>('/reasons', []),
    business: await get<BusinessSettings | null>('/settings/business', null),
    employees: offlineEmployees(ctx),
    customers,
    openOrders: [...(await orders('OPEN')), ...(await orders('HELD'))],
    currentShift: await get<CashShift | null>('/staff/cash-shifts/current', null),
  };
}

// ── upload ──────────────────────────────────────────────────────────────────

const issue = (code: SyncIssueRef['code'], detail?: Record<string, unknown>): SyncIssueRef => ({
  code,
  ...(detail ? { detail } : {}),
});

/** What an owner should look at in an order made offline. */
function orderIssues(ctx: MockContext, record: Extract<UploadRecord, { kind: 'order' }>) {
  const out: SyncIssueRef[] = [];
  const { order, approvals } = record.data;
  for (const a of approvals) {
    out.push(
      issue('APPROVED_OFFLINE', {
        subject: a.subject,
        action: a.verifiedOffline.action,
        employee: a.verifiedOffline.employeeName,
        reason: a.verifiedOffline.reasonCode,
      }),
    );
  }
  const state = db.get();
  for (const line of order.lines) {
    const row = state.locationProducts.find(
      (r) => r.productId === line.productId && r.locationId === order.locationId,
    );
    const product = state.products.find((p) => p.id === line.productId);
    if (!product?.isActive || !row?.enabled) {
      out.push(issue('PRODUCT_INACTIVE', { productId: line.productId, name: line.name }));
    } else {
      const price = row.priceOverride?.amount ?? product.basePrice.amount;
      if (
        line.serviceType !== 'TAKEAWAY' &&
        order.type === 'RETAIL' &&
        price !== line.unitPrice.amount
      ) {
        out.push(
          issue('PRICE_DIFFERS', {
            productId: line.productId,
            name: line.name,
            sold: line.unitPrice.amount,
            now: price,
          }),
        );
      }
    }
  }
  const age = Date.now() - new Date(record.createdAt).getTime();
  if (age > 86_400_000) out.push(issue('STALE_SALE', { hours: Math.round(age / 3_600_000) }));
  if (order.number && state.orders.some((o) => o.id !== order.id && o.number === order.number)) {
    out.push(issue('NUMBER_DUPLICATE', { number: order.number }));
  }
  void ctx;
  return out;
}

function saveIssues(
  ctx: MockContext,
  record: UploadRecord,
  label: string,
  refs: SyncIssueRef[],
): void {
  if (!refs.length) return;
  const device = ctx.me.device;
  db.update((d) => {
    d.syncIssues ??= [];
    for (const r of refs) {
      d.syncIssues.push({
        id: newId('sis'),
        tenantId: ctx.me.tenant.id,
        locationId: ctx.me.currentLocation?.id ?? '',
        code: r.code,
        severity: r.code === 'APPROVED_OFFLINE' ? 'LOW' : 'MEDIUM',
        recordId: record.id,
        recordKind: record.kind,
        recordLabel: label,
        deviceId: device?.id ?? '',
        deviceName: device?.name ?? '',
        detail: r.detail ?? {},
        status: 'OPEN',
        createdAt: nowIso(),
      });
    }
  });
}

/** Keep the till's number series ahead of what it used (so the next snapshot continues it). */
function noteNumber(ctx: MockContext, tillCode: string, scope: NumberScope, number: string) {
  const n = Number(number.match(/(\d+)$/)?.[1] ?? 0);
  const key = tillSequenceKey(ctx.me.currentLocation!.id, tillCode, scope);
  db.update((d) => {
    d.orderSequences[key] = Math.max(d.orderSequences[key] ?? 0, n);
  });
}

const hashes = new Map<string, string>();

function applyRecord(ctx: MockContext, tillCode: string, record: UploadRecord): UploadResult {
  const tenantId = ctx.me.tenant.id;
  const seen = hashes.get(record.id);
  if (seen === record.hash) return { id: record.id, result: 'DUPLICATE' };
  const existed = seen !== undefined;
  hashes.set(record.id, record.hash);
  switch (record.kind) {
    case 'customer': {
      const { customer } = record.data;
      db.update((d) => {
        const i = d.customers.findIndex((c) => c.id === customer.id);
        if (i >= 0) d.customers[i] = { ...d.customers[i]!, ...customer };
        else d.customers.push({ ...customer, tenantId: tenantId as Customer['tenantId'] });
      });
      return { id: record.id, result: existed ? 'MERGED' : 'CREATED' };
    }
    case 'order': {
      const { order } = record.data;
      const before = db.get().orders.find((o) => o.id === order.id);
      const refs = orderIssues(ctx, record);
      db.update((d) => {
        const i = d.orders.findIndex((o) => o.id === order.id);
        const row = { ...order, tenantId };
        if (i >= 0) d.orders[i] = row;
        else d.orders.push(row);
        // Credit sales and their refunds move the customer's balance (the till did the same).
        const credit = (o: Order | undefined) =>
          (o?.payments ?? [])
            .filter((p) => p.method === 'CREDIT')
            .reduce((sum, p) => sum + (p.kind === 'SALE' ? 1 : -1) * p.amount.amount, 0);
        const delta = credit(order) - credit(before);
        if (delta && order.customer) {
          const c = d.customers.find((x) => x.id === order.customer?.id);
          if (c)
            c.outstanding = { ...c.outstanding, amount: Math.max(0, c.outstanding.amount + delta) };
        }
        d.kots.push(
          ...record.data.kots
            .filter((k) => !d.kots.some((x) => x.id === k.id))
            .map((k) => ({ ...k, tenantId, status: 'COMPLETED' as const })),
        );
      });
      noteNumber(ctx, tillCode, 'ORDER', order.number);
      for (const k of record.data.kots) noteNumber(ctx, tillCode, 'KOT', k.number);
      for (const r of order.returns) noteNumber(ctx, tillCode, 'RETURN', r.number);
      saveIssues(ctx, record, order.number, refs);
      if (refs.length) return { id: record.id, result: 'NEEDS_ATTENTION', issues: refs };
      return { id: record.id, result: before ? 'MERGED' : 'CREATED' };
    }
    case 'customerPayment': {
      const p = record.data;
      db.update((d) => {
        if (d.customerPayments.some((x) => x.id === p.paymentId)) return;
        d.customerPayments.push({
          id: p.paymentId,
          tenantId,
          customerId: p.customerId as Customer['id'],
          number: p.number,
          amount: { amount: p.amount, currency: ctx.me.tenant.currency },
          method: p.method as 'CASH' | 'CARD',
          ...(p.reference ? { reference: p.reference } : {}),
          locationId: ctx.me.currentLocation?.id as never,
          receivedBy: record.actor.name,
          at: record.createdAt,
        });
        const c = d.customers.find((x) => x.id === p.customerId);
        if (c)
          c.outstanding = {
            ...c.outstanding,
            amount: Math.max(0, c.outstanding.amount - p.amount),
          };
      });
      noteNumber(ctx, tillCode, 'CUSTOMER_PAYMENT', p.number);
      return { id: record.id, result: 'CREATED' };
    }
    case 'shiftOpen': {
      const { shift } = record.data;
      db.update((d) => {
        if (d.cashShifts.some((s) => s.id === shift.id)) return;
        d.cashShifts.push({
          id: shift.id,
          tenantId,
          number: shift.number,
          locationId: shift.locationId,
          deviceId: shift.deviceId,
          status: 'OPEN',
          openedBy: shift.openedBy,
          openedAt: shift.openedAt,
          openingFloat: shift.openingFloat,
          events: [],
        } as never);
      });
      noteNumber(ctx, tillCode, 'CASH_SHIFT', shift.number);
      saveIssues(ctx, record, shift.number, [
        issue('APPROVED_OFFLINE', {
          action: 'staff.cash.shift.open',
          employee: shift.openedBy.name,
        }),
      ]);
      return { id: record.id, result: 'CREATED' };
    }
    case 'cashEvent': {
      const e = record.data;
      db.update((d) => {
        const s = d.cashShifts.find((x) => x.id === e.shiftId) as
          { events: { id: string }[] } | undefined;
        if (!s || s.events.some((x) => x.id === e.eventId)) return;
        s.events.push({
          id: e.eventId,
          type: e.type,
          amount: { amount: e.amount, currency: ctx.me.tenant.currency },
          note: e.note,
          by: record.actor.name,
          at: record.createdAt,
        } as never);
      });
      return { id: record.id, result: 'CREATED' };
    }
    case 'shiftClose': {
      const c = record.data;
      let closed = false;
      db.update((d) => {
        const s = d.cashShifts.find((x) => x.id === c.shiftId) as
          Record<string, unknown> | undefined;
        if (!s || s.status !== 'OPEN') return;
        Object.assign(s, {
          status: 'CLOSED',
          closedAt: record.createdAt,
          closedBy: {
            employeeId: c.verifiedOffline.employeeId,
            name: c.verifiedOffline.employeeName,
          },
          countedCash: { amount: c.countedCash, currency: ctx.me.tenant.currency },
          ...(c.note ? { note: c.note } : {}),
        });
        closed = true;
      });
      if (!closed) {
        return {
          id: record.id,
          result: 'REJECTED',
          error: { code: 'NOT_FOUND', message: 'Shift not open' },
        };
      }
      return { id: record.id, result: 'CREATED' };
    }
    case 'drawerOpen': {
      saveIssues(ctx, record, 'Cash drawer', [
        issue('APPROVED_OFFLINE', {
          action: 'pos.drawer.open',
          employee: record.data.verifiedOffline.employeeName,
          reason: record.data.verifiedOffline.reasonCode,
        }),
      ]);
      return { id: record.id, result: 'CREATED' };
    }
    case 'return':
      return { id: record.id, result: 'CREATED' };
  }
}

const heartbeats = new Map<string, TillStatus & { appVersion: string }>();

export function createSyncHandlers(handlers: () => RequestHandler[]) {
  return [
    http.get(
      `${API}/health`,
      handle(() => HttpResponse.json({ status: 'ok', time: nowIso() })),
    ),

    http.get(
      `${API}/sync/snapshot`,
      handle(async ({ request }) => {
        const ctx = resolveContext(request, { requireLocation: true });
        const { tillCode } = requireOfflineTill(ctx);
        return HttpResponse.json(await snapshot(handlers, request, ctx, tillCode));
      }),
    ),

    // OFFLINE-10: a plain answer for the "Pair this till" form (the server checks the code).
    http.post(
      `${API}/sync/pair`,
      handle(async ({ request }) => {
        resolveContext(request, { requireLocation: true });
        const body = (await request.json().catch(() => ({}))) as { deviceId?: string };
        return HttpResponse.json({
          deviceId: body.deviceId ?? '',
          deviceKey: `${body.deviceId ?? ''}.mock`,
        });
      }),
    ),

    // The mock keeps no change log: every pull takes a new snapshot (410 RESNAPSHOT).
    http.get(
      `${API}/sync/changes`,
      handle(({ request }) => {
        const ctx = resolveContext(request, { requireLocation: true });
        requireOfflineTill(ctx);
        throw new MockHttpError('RESNAPSHOT', 410, 'Take a new snapshot');
      }),
    ),

    http.post(
      `${API}/sync/upload`,
      handle(async ({ request }) => {
        const ctx = resolveContext(request, { requireLocation: true });
        const { tillCode } = requireOfflineTill(ctx);
        const body = (await request.json()) as SyncUploadRequest;
        if (!Array.isArray(body.records) || body.records.length > 50) {
          throw new MockHttpError('VALIDATION_FAILED', 400, 'At most 50 records per upload');
        }
        const results = body.records.map((r) => {
          try {
            return applyRecord(ctx, tillCode, r);
          } catch (error) {
            return {
              id: r.id,
              result: 'REJECTED' as const,
              error: { code: 'INTERNAL_ERROR', message: String(error) },
            };
          }
        });
        return HttpResponse.json({ serverTime: nowIso(), results });
      }),
    ),

    http.post(
      `${API}/sync/heartbeat`,
      handle(async ({ request }) => {
        const ctx = resolveContext(request, { requireLocation: true });
        const body = (await request.json()) as {
          deviceId: string;
          pendingRecords: number;
          oldestPendingAt: string | null;
          appVersion: string;
          offlineReady: boolean;
        };
        const device = db.get().devices.find((d) => d.id === body.deviceId);
        heartbeats.set(body.deviceId, {
          deviceId: body.deviceId,
          deviceName: device?.name ?? body.deviceId,
          tillCode: device?.tillCode ?? null,
          offlineTill: !!device?.offlineTill,
          lastSeenAt: nowIso(),
          pendingRecords: body.pendingRecords,
          oldestPendingAt: body.oldestPendingAt,
          offlineReady: body.offlineReady,
          appVersion: body.appVersion,
        });
        void ctx;
        return HttpResponse.json({
          serverTime: nowIso(),
          offlineSelling: true,
          offlineTill: true,
          resnapshot: false,
          minAppVersion: null,
        });
      }),
    ),

    http.get(
      `${API}/sync/tills`,
      handle(({ request }) => {
        const ctx = resolveContext(request, { requireLocation: true });
        const devices = db
          .get()
          .devices.filter(
            (d) => d.tenantId === ctx.me.tenant.id && d.locationId === ctx.me.currentLocation?.id,
          );
        return HttpResponse.json<TillStatus[]>(
          devices
            .filter((d) => d.offlineTill)
            .map((d) => {
              const { appVersion: _a, ...hb } = heartbeats.get(d.id) ?? {
                appVersion: '',
                deviceId: d.id,
                deviceName: d.name,
                tillCode: d.tillCode ?? null,
                offlineTill: true,
                lastSeenAt: null,
                pendingRecords: 0,
                oldestPendingAt: null,
                offlineReady: false,
              };
              return hb;
            }),
        );
      }),
    ),

    http.get(
      `${API}/sync/issues`,
      handle(({ request }) => {
        const ctx = resolveContext(request);
        requirePermission(ctx, 'report.audit.view');
        const p = new URL(request.url).searchParams;
        const status = p.get('status');
        const locationId = p.get('locationId');
        const code = p.get('code');
        const deviceId = p.get('deviceId');
        const items: SyncIssue[] = (db.get().syncIssues ?? [])
          .filter(
            (i) =>
              i.tenantId === ctx.me.tenant.id &&
              (!status || i.status === status) &&
              (!locationId || i.locationId === locationId) &&
              (!code || i.code === code) &&
              (!deviceId || i.deviceId === deviceId),
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map(({ tenantId: _t, locationId: _l, ...i }) => i);
        return HttpResponse.json(paginate(items, new URL(request.url)));
      }),
    ),

    http.post(
      `${API}/sync/issues/:id/resolve`,
      handle(async ({ request, params }) => {
        const ctx = resolveContext(request);
        requirePermission(ctx, 'report.audit.view');
        const body = (await request.json().catch(() => ({}))) as { note?: string };
        let found: SyncIssue | undefined;
        db.update((d) => {
          const i = (d.syncIssues ?? []).find(
            (x) => x.id === params.id && x.tenantId === ctx.me.tenant.id,
          );
          if (!i) return;
          i.status = 'RESOLVED';
          i.resolvedAt = nowIso();
          i.resolvedBy = { id: ctx.me.user.id, name: ctx.me.user.displayName };
          if (body.note) i.note = body.note;
          const { tenantId: _t, locationId: _l, ...view } = i;
          found = view;
        });
        if (!found) throw new MockHttpError('NOT_FOUND', 404, 'Issue not found');
        return HttpResponse.json(found);
      }),
    ),
  ];
}

export type { EmployeeSummary };
