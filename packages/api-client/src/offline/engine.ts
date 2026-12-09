import type {
  CancelItemRequest,
  CancelOrderRequest,
  CashShift,
  CashShiftEventRequest,
  CategoryTreeNode,
  ChargeType,
  CloseCashShiftRequest,
  CreateAdjustmentRequest,
  CreateCustomerRequest,
  CreateOrderRequest,
  CreateReturnRequest,
  Customer,
  CustomerDetail,
  CustomerListParams,
  CustomerListResponse,
  CustomerPayment,
  EmployeeSummary,
  EmployeeVerification,
  EmployeeVerificationRequest,
  KitchenStation,
  Kot,
  KotListParams,
  MeResponse,
  Money,
  NumberScope,
  OfflineEmployee,
  OfflineOrderRecord,
  OpenCashShiftRequest,
  Order,
  OrderApprovalRequest,
  OrderLine,
  OrderLineInput,
  OrderListParams,
  OrderReturn,
  OrderType,
  OrderTypeInput,
  OutboxDataByKind,
  OutboxKind,
  Paginated,
  PayOrderRequest,
  Payment,
  PaymentMethod,
  PaymentMethodSetting,
  PosSettings,
  Promotion,
  QuickPadLayout,
  Reason,
  ReceiveCustomerPaymentRequest,
  RestaurantTable,
  SaleAdjustment,
  SendToKitchenResponse,
  SensitiveActionCode,
  SensitiveActionContext,
  SyncTill,
  UpdateOrderLinesRequest,
  UploadRecord,
  VerifiedOffline,
  BusinessSettings,
} from '@rbp/types';
import { SENSITIVE_ACTIONS } from '@rbp/types';
import {
  allocate,
  computeTotals,
  lineKey,
  lineOrderType,
  newId as defaultNewId,
  openItemKey,
  orderLineKey,
  normalizePhone,
  priceForOrderType,
} from '@rbp/utils';
import { ApiError } from '../errors';
import { mergeNumbers, type Numbers } from './pull';
import { formatTillNumber, isTillCode, parseTillNumber } from './numbers';
import { buildLocalReceipt } from './receipt';
import type { OfflineStore, OutboxEntry } from './store';

/**
 * The till without the server (plan §5.3, §7–§9): reads come from the local copy, every write
 * is done here with the same rules the server applies and saved as an outbox record that the
 * sync worker uploads later. Ids are made on the till with the server's prefixes, numbers come
 * from the till's own series, and approvals use the offline PIN check.
 */

export const OFFLINE_SCHEMA_VERSION = 1;
/** How long finished sales stay on the till for returns and reprints (D14). */
export const RECENT_DAYS = 7;
const PIN_TRIES = 5;
const PIN_LOCK_MS = 5 * 60_000;
/** An offline approval is good for one action, soon after (like the server's). */
const VERIFICATION_TTL_MS = 5 * 60_000;

export interface OfflineTillDeps {
  store: OfflineStore;
  appVersion: string;
  /** Checks a PIN against an employee's `offlinePinCheck` (argon2id in the app). */
  checkPin: (check: string, pin: string) => Promise<boolean>;
  now?: () => Date;
  newId?: (prefix: string) => string;
}

export interface ActiveEmployee {
  id: string;
  fullName: string;
}

const fail = (code: ApiError['code'], message: string, status: number, details = {}) =>
  new ApiError(code, message, status, { details });
const needsConnection = (what: string, reason?: string) =>
  fail('NEEDS_CONNECTION', `${what} needs the internet`, 503, {
    what,
    ...(reason ? { reason } : {}),
  });
/**
 * The till has no whole copy yet (first start, cleared, or the server's limit refused it): it
 * can't sell offline until it is back online (FRONTEND_TICKET_OFFLINE_09).
 */
const noCopy = (what: string) => needsConnection(what, 'NO_OFFLINE_COPY');
const conflict = (message: string, details = {}) => fail('CONFLICT', message, 409, details);
/**
 * The shift on screen isn't the one the till's copy has (opened or closed online since the copy):
 * say so, rather than "changed by someone else" (FRONTEND_TICKET_OFFLINE_11).
 */
const shiftNotOnTill = () => needsConnection('This shift', 'SHIFT_NOT_ON_TILL');
const fieldError = (field: string, key: string, message: string, details = {}) =>
  fail('VALIDATION_FAILED', message, 400, { fieldErrors: { [field]: key }, ...details });

/** Small, stable hash of a record's content (FNV-1a, 32-bit, hex). */
export function contentHash(value: unknown): string {
  const text = JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const methodOffline: Record<PaymentMethod, boolean> = {
  CASH: true,
  CARD: true,
  CREDIT: true,
  BANK_TRANSFER: false,
};

export function createOfflineTill(deps: OfflineTillDeps) {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const iso = () => now().toISOString();
  const makeId = deps.newId ?? ((prefix: string) => defaultNewId(prefix));
  /** Offline approvals waiting to be used: `offline:<id>` → who, what, when. */
  const verifications = new Map<
    string,
    { employee: OfflineEmployee; action: SensitiveActionCode; at: string }
  >();

  // ── context ────────────────────────────────────────────────────────────────

  async function me(): Promise<MeResponse> {
    const value = await store.getWhole<MeResponse>('me');
    if (!value) throw noCopy('Opening the till for the first time');
    return value;
  }

  async function settings(): Promise<PosSettings> {
    const value = await store.getWhole<PosSettings>('posSettings');
    if (!value) throw noCopy('The till settings');
    return value;
  }

  async function actor(): Promise<{ employeeId: string | null; name: string }> {
    const active = await store.getMeta<ActiveEmployee>('activeEmployee');
    if (active) return { employeeId: active.id, name: active.fullName };
    const m = await me();
    return { employeeId: null, name: m.user.displayName };
  }

  async function location() {
    const m = await me();
    if (!m.currentLocation) throw needsConnection('Choosing a location');
    return m.currentLocation;
  }

  async function nextNumber(scope: NumberScope): Promise<string> {
    const till = await store.getWhole<SyncTill>('till');
    if (!till) throw noCopy('Numbering a sale');
    if (!till.offlineTill || !isTillCode(till.tillCode)) {
      throw fail('OFFLINE_NOT_ALLOWED', 'This till has no till code for offline selling', 403);
    }
    const loc = await location();
    // Read and write the counter as one step, also across tabs of this till (code review #4).
    const n = await numbersLock(async () => {
      const numbers = mergeNumbers(await store.getMeta<Numbers>('numbers'), till.lastNumbers);
      numbers[scope] += 1;
      await store.setMeta('numbers', numbers);
      return numbers[scope];
    });
    return formatTillNumber(scope, loc.code, till.tillCode, n);
  }

  /**
   * FRONTEND_TICKET_OFFLINE_10: the server numbers this till's online sales, returns, tickets and
   * shifts from the same per-till series the till uses offline. Every number an online answer
   * carries moves the till's counters on, so an offline sale never reuses it.
   */
  async function noteNumbers(value: unknown): Promise<void> {
    const found: string[] = [];
    collectNumbers(value, found, 0);
    if (!found.length) return;
    const till = await store.getWhole<SyncTill>('till');
    const loc = (await store.getWhole<MeResponse>('me'))?.currentLocation;
    if (!till || !isTillCode(till.tillCode) || !loc) return;
    const seen = found
      .map((n) => parseTillNumber(n, loc.code, till.tillCode as string))
      .filter((x): x is NonNullable<typeof x> => !!x);
    if (!seen.length) return;
    await numbersLock(async () => {
      const numbers = mergeNumbers(await store.getMeta<Numbers>('numbers'), till.lastNumbers);
      let changed = false;
      for (const { scope, n } of seen) {
        if (n > numbers[scope]) {
          numbers[scope] = n;
          changed = true;
        }
      }
      if (changed) await store.setMeta('numbers', numbers);
    });
  }

  const money = async (amount: number): Promise<Money> => ({
    amount,
    currency: (await me()).tenant.currency,
  });

  // ── approvals (plan §8) ────────────────────────────────────────────────────

  async function checkLock() {
    const tries = await store.getMeta<{ count: number; until: string | null }>('pinTries');
    if (tries?.until && new Date(tries.until) > now()) {
      throw fail('EMPLOYEE_LOCKED', 'Too many incorrect attempts', 423, { until: tries.until });
    }
    return tries?.until ? { count: 0, until: null } : (tries ?? { count: 0, until: null });
  }

  /** The location's employee with this PIN (slow check, managers first). */
  async function employeeByPin(pin: string, prefer?: (e: OfflineEmployee) => boolean) {
    const tries = await checkLock();
    const loc = await location();
    const all = (await store.rows('employee')).filter(
      (e) =>
        e.isActive &&
        e.offlinePinCheck &&
        (!e.locationIds.length || e.locationIds.includes(loc.id)),
    );
    const ordered = prefer ? [...all.filter(prefer), ...all.filter((e) => !prefer(e))] : all;
    for (const e of ordered) {
      if (e.offlinePinCheck && (await deps.checkPin(e.offlinePinCheck, pin))) {
        await store.setMeta('pinTries', { count: 0, until: null });
        return e;
      }
    }
    const count = tries.count + 1;
    await store.setMeta('pinTries', {
      count: count >= PIN_TRIES ? 0 : count,
      until: count >= PIN_TRIES ? new Date(now().getTime() + PIN_LOCK_MS).toISOString() : null,
    });
    if (count >= PIN_TRIES) throw fail('EMPLOYEE_LOCKED', 'Too many incorrect attempts', 423);
    throw fail('INVALID_PIN', 'Incorrect PIN', 401);
  }

  async function verifyEmployee(body: EmployeeVerificationRequest): Promise<EmployeeVerification> {
    const permission = SENSITIVE_ACTIONS[body.action]?.permission;
    const employee = await employeeByPin(body.pin, (e) =>
      permission ? e.permissions.includes(permission) : true,
    );
    if (permission && !employee.permissions.includes(permission)) {
      throw fail('EMPLOYEE_NOT_AUTHORIZED', `${employee.fullName} cannot ${permission}`, 403, {
        employee: employee.fullName,
        permission,
        action: body.action,
      });
    }
    const id = `offline:${makeId('ver')}`;
    const at = iso();
    verifications.set(id, { employee, action: body.action, at });
    return {
      verificationId: id,
      employee: {
        id: employee.id,
        code: employee.code,
        fullName: employee.fullName,
        jobTitle: employee.jobTitle,
      },
      verifiedAt: at,
      expiresAt: new Date(now().getTime() + VERIFICATION_TTL_MS).toISOString(),
      action: body.action,
    };
  }

  /** Use an offline approval once, for its action. */
  async function spendVerification(
    v: SensitiveActionContext | undefined,
    action: SensitiveActionCode,
  ): Promise<{ verified: VerifiedOffline; approval: Order['cancellation'] & object }> {
    const entry = v ? verifications.get(v.verificationId) : undefined;
    if (
      !v ||
      !entry ||
      entry.action !== action ||
      now().getTime() - new Date(entry.at).getTime() > VERIFICATION_TTL_MS
    ) {
      throw fail('VERIFICATION_REQUIRED', 'An employee needs to confirm this with their PIN', 428, {
        action,
      });
    }
    verifications.delete(v.verificationId);
    const reasons = (await store.getWhole<Reason[]>('reasons')) ?? [];
    const reason = reasons.find((r) => r.code === v.reasonCode);
    const verified: VerifiedOffline = {
      employeeId: entry.employee.id,
      employeeName: entry.employee.fullName,
      action,
      at: iso(),
      reasonCode: v.reasonCode,
      ...(v.reasonComment ? { reasonComment: v.reasonComment } : {}),
    };
    return {
      verified,
      approval: {
        reason: {
          code: v.reasonCode,
          label: reason?.label ?? v.reasonCode,
          ...(v.reasonComment ? { comment: v.reasonComment } : {}),
        },
        approvedBy: { id: entry.employee.id, fullName: entry.employee.fullName },
        at: verified.at,
      },
    };
  }

  // ── outbox ────────────────────────────────────────────────────────────────

  async function queue<K extends OutboxKind>(
    kind: K,
    id: string,
    data: OutboxDataByKind[K],
  ): Promise<void> {
    const record = {
      kind,
      id,
      createdAt: iso(),
      actor: await actor(),
      hash: contentHash(data),
      data,
    } as UploadRecord;
    await store.putOutbox({
      id,
      kind,
      record,
      status: 'pending',
      attempts: 0,
      appVersion: deps.appVersion,
      schemaVersion: OFFLINE_SCHEMA_VERSION,
      updatedAt: iso(),
    });
  }

  async function currentShiftId() {
    return (await store.getWhole<CashShift | null>('currentShift'))?.id ?? null;
  }

  /** Save an order changed offline and queue its whole state (one record per order). */
  async function saveOrder(
    order: Order,
    approval?: { subject: string; verifiedOffline: VerifiedOffline },
  ): Promise<Order> {
    const takenOver =
      !(await store.row('localOrder', order.id)) &&
      !!((await store.row('openOrder', order.id)) ?? (await store.row('recentOrder', order.id)));
    await store.putRows('localOrder', [order]);
    const previous = (await store.outbox()).find((e) => e.id === order.id);
    const before = previous?.record.kind === 'order' ? previous.record.data : undefined;
    const kots = (await store.rows('localKot')).filter((k) => k.orderId === order.id);
    const data: OfflineOrderRecord = {
      order,
      baseVersion: before ? before.baseVersion : takenOver ? 0 : null,
      catalogVersion: (await store.getMeta<string>('catalogVersion')) ?? '',
      kots,
      approvals: [...(before?.approvals ?? []), ...(approval ? [approval] : [])],
      shiftId: before?.shiftId ?? (await currentShiftId()),
    };
    await queue('order', order.id, data);
    return order;
  }

  // ── orders ────────────────────────────────────────────────────────────────

  async function findOrder(id: string): Promise<Order> {
    const order =
      (await store.row('localOrder', id)) ??
      (await store.row('openOrder', id)) ??
      (await store.row('recentOrder', id));
    if (!order) throw needsConnection('This sale');
    return order;
  }

  /** Every order the till knows, the till's own version first. */
  async function allOrders(): Promise<Order[]> {
    const byId = new Map<string, Order>();
    for (const o of await store.rows('recentOrder')) byId.set(o.id, o);
    for (const o of await store.rows('openOrder')) byId.set(o.id, o);
    for (const o of await store.rows('localOrder')) byId.set(o.id, o);
    return [...byId.values()];
  }

  async function totalsFor(order: Pick<Order, 'lines' | 'adjustments'>) {
    const s = await settings();
    return computeTotals(
      order.lines
        .filter((l) => l.quantity > 0)
        .map((l) => ({
          // An open item (A-418) is told apart by its own line id.
          productId: l.productId ?? openItemKey(l.id),
          unitPrice: l.unitPrice,
          quantity: l.quantity,
          taxMode: l.taxMode,
          serviceCharge: l.serviceCharge,
          ...(l.serviceType ? { serviceType: l.serviceType } : {}),
        })),
      {
        serviceChargeBps: s.serviceChargeBps,
        taxRateBps: s.taxRateBps,
        parcelPacking: s.parcelPacking ?? null,
      },
      (await me()).tenant.currency,
      order.adjustments,
    );
  }

  /** The kitchen station a line goes to: its product's, or an open item's own (A-418). */
  async function lineStation(line: Pick<OrderLine, 'productId' | 'stationId'>) {
    if (!line.productId) return line.stationId ?? null;
    return (await store.row('locationProduct', line.productId))?.stationId ?? null;
  }

  async function resolveLines(input: OrderLineInput[], orderType: OrderType): Promise<OrderLine[]> {
    if (orderType !== 'DINE_IN' && input.some((l) => l.serviceType === 'TAKEAWAY')) {
      throw fail('VALIDATION_FAILED', 'Takeaway items can only be added to a dine-in order', 400);
    }
    const unsellable: string[] = [];
    const lines: OrderLine[] = [];
    const m = await me();
    for (const l of input) {
      const { quantity, note, serviceType } = l;
      if (l.openItem) {
        // A-418: name and price as typed; no product, no stock, no kitchen ticket.
        if (!m.permissions.includes('pos.openItem' as never)) {
          throw fail('FORBIDDEN', 'Open items need the pos.openItem permission', 403);
        }
        if ((await settings()).openItemEnabled === false) {
          throw fail('CONFLICT', 'Open items are turned off at this location', 409, {
            reason: 'OPEN_ITEM_DISABLED',
          });
        }
        lines.push({
          id: l.id ?? makeId('ln'),
          productId: null,
          openItem: true,
          code: 'OPEN',
          name: l.openItem.name,
          nameTranslations: {},
          quantity,
          cancelledQuantity: 0,
          returnedQuantity: 0,
          sentQuantity: 0,
          ...(note ? { note } : {}),
          unitPrice: await money(l.openItem.unitPrice),
          taxMode: l.openItem.taxMode ?? 'INCLUSIVE',
          serviceCharge: l.openItem.serviceCharge ?? false,
          ...(l.openItem.stationId ? { stationId: l.openItem.stationId } : {}),
        });
        continue;
      }
      const productId = l.productId ?? '';
      const row = await store.row('locationProduct', productId);
      if (!row || !row.enabled || !row.isAvailable) unsellable.push(productId);
      const parcel = serviceType === 'TAKEAWAY';
      lines.push({
        // OFFLINE-01: the id an online try of this sale already used, if any.
        id: l.id ?? makeId('ln'),
        productId,
        code: row?.code ?? '',
        name: row?.name ?? productId,
        nameTranslations: row?.nameTranslations ?? {},
        quantity,
        cancelledQuantity: 0,
        returnedQuantity: 0,
        sentQuantity: 0,
        ...(note ? { note } : {}),
        unitPrice: row
          ? priceForOrderType(row, lineOrderType(orderType, serviceType))
          : await money(0),
        taxMode: row?.taxMode ?? 'INCLUSIVE',
        serviceCharge: !parcel && (row?.serviceCharge ?? false),
        ...(parcel ? { serviceType: 'TAKEAWAY' as const } : {}),
      });
    }
    if (unsellable.length) {
      throw conflict('Some items are not sold here right now', {
        productIds: unsellable,
        reason: 'UNSELLABLE',
      });
    }
    return lines;
  }

  async function adjustmentsFor(orderId: string, ids: string[]): Promise<SaleAdjustment[]> {
    const order =
      (await store.row('localOrder', orderId)) ?? (await store.row('openOrder', orderId));
    const out: SaleAdjustment[] = [];
    for (const id of ids) {
      const a =
        (await store.row('localAdjustment', id)) ?? order?.adjustments.find((x) => x.id === id);
      if (!a || a.status !== 'ACTIVE') {
        throw conflict('Discount or charge is no longer valid', {
          adjustmentId: id,
          reason: 'ADJUSTMENT',
        });
      }
      out.push(a);
    }
    await store.deleteRows(
      'localAdjustment',
      out.map((a) => a.id),
    );
    return out;
  }

  async function customerFor(id: string | null | undefined): Promise<Order['customer']> {
    if (!id) return null;
    const c = await store.row('customer', id);
    if (!c) throw fieldError('customerId', 'validation.required', 'Unknown customer');
    return { id: c.id, name: c.name, phone: c.phones.find((p) => p.primary)?.number ?? null };
  }

  async function sharesTables() {
    const business = await store.getWhole<BusinessSettings | null>('business');
    return !!(business?.sharedTables ?? (await me()).tenant.sharedTables);
  }

  async function resolveOrderType(
    input: OrderTypeInput,
    ownId?: string,
  ): Promise<Pick<Order, 'type' | 'table' | 'delivery'>> {
    const type = input.type ?? 'RETAIL';
    const name = (await actor()).name;
    if (type === 'DINE_IN') {
      if (!input.tableId) throw fieldError('tableId', 'validation.tableRequired', 'Choose a table');
      const table = await store.row('table', input.tableId);
      if (!table) throw fieldError('tableId', 'validation.tableRequired', 'Unknown table');
      if (!(await sharesTables())) {
        const busy = (await allOrders()).some(
          (o) =>
            o.id !== ownId &&
            o.table?.id === table.id &&
            (o.status === 'OPEN' || o.status === 'HELD'),
        );
        if (busy) {
          throw conflict(`Table ${table.name} is occupied`, {
            tableId: table.id,
            reason: 'TABLE_OCCUPIED',
          });
        }
      }
      return { type, table: { id: table.id, name: table.name }, delivery: null };
    }
    if (type === 'DELIVERY') {
      if (!input.delivery)
        throw fieldError('delivery', 'validation.addressRequired', 'Delivery address needed');
      const { instructions, ...rest } = input.delivery;
      return {
        type,
        table: null,
        delivery: {
          ...rest,
          ...(instructions ? { instructions } : {}),
          status: 'NEW',
          history: [{ status: 'NEW', at: iso(), by: name }],
        },
      };
    }
    return { type, table: null, delivery: null };
  }

  async function createKots(
    order: Order,
    kind: Kot['kind'],
    items: {
      line: OrderLine;
      quantity: number;
      disposition?: Kot['items'][number]['disposition'];
    }[],
  ): Promise<Kot[]> {
    const loc = await location();
    const stations = (await store.getWhole<KitchenStation[]>('kitchenStations')) ?? [];
    const byStation = new Map<string, typeof items>();
    for (const item of items) {
      const stationId = await lineStation(item.line);
      if (!stationId) continue;
      byStation.set(stationId, [...(byStation.get(stationId) ?? []), item]);
    }
    const kots: Kot[] = [];
    const by = (await actor()).name;
    for (const [stationId, group] of byStation) {
      const station = stations.find((s) => s.id === stationId) as
        (KitchenStation & { name?: string }) | undefined;
      kots.push({
        id: makeId('kot'),
        number: await nextNumber('KOT'),
        kind,
        orderId: order.id,
        orderNumber: order.number,
        orderType: order.type,
        table: order.table?.name ?? null,
        locationId: loc.id,
        stationId,
        stationName: station?.name ?? station?.code ?? stationId,
        status: 'NEW',
        items: group.map(({ line, quantity, disposition }) => ({
          id: makeId('ki'),
          lineId: line.id,
          productId: line.productId,
          name: line.name,
          quantity,
          ...(line.note ? { note: line.note } : {}),
          ...(disposition ? { disposition } : {}),
          ...(line.serviceType === 'TAKEAWAY' && order.type === 'DINE_IN' ? { parcel: true } : {}),
        })),
        createdBy: by,
        createdAt: iso(),
      });
    }
    await store.putRows('localKot', kots);
    return kots;
  }

  /** Cash in / out of this till's open shift, so the close shows the right expected cash. */
  async function shiftCash(change: { sales?: number; refunds?: number }) {
    const shift = await store.getWhole<CashShift | null>('currentShift');
    if (!shift) return;
    const sales = change.sales ?? 0;
    const refunds = change.refunds ?? 0;
    await store.setWhole('currentShift', {
      ...shift,
      cashSales: { ...shift.cashSales, amount: shift.cashSales.amount + sales },
      cashRefunds: { ...shift.cashRefunds, amount: shift.cashRefunds.amount + refunds },
      expectedCash: { ...shift.expectedCash, amount: shift.expectedCash.amount + sales - refunds },
    });
  }

  async function updateCustomerBalance(customerId: string, delta: number) {
    const c = await store.row('customer', customerId);
    if (!c) return;
    await store.putRows('customer', [
      {
        ...c,
        outstanding: { ...c.outstanding, amount: Math.max(0, c.outstanding.amount + delta) },
        ...(delta > 0 ? { lastOrderAt: iso() } : {}),
        updatedAt: iso(),
      },
    ]);
  }

  async function payment(
    method: PaymentMethod,
    amount: Money,
    kind: Payment['kind'],
    extra: Partial<Payment> = {},
  ): Promise<Payment> {
    const at = iso();
    return {
      id: makeId('pay'),
      method,
      amount,
      status: 'CAPTURED',
      kind,
      createdAt: at,
      occurredAt: at,
      shiftId: await currentShiftId(),
      createdBy: (await actor()).name,
      ...extra,
    };
  }

  const orders = {
    list: async (params: OrderListParams = {}): Promise<Paginated<Order>> => {
      const q = params.search?.trim().toLowerCase();
      // Numbers are kept as +94…: a typed 077… must match without its leading 0 (found on the
      // till 2026-12-09: a customer made offline wasn't found by the number just entered).
      const digits = q?.replace(/\D/g, '').replace(/^0+/, '');
      const items = (await allOrders())
        .filter(
          (o) =>
            (!params.status || o.status === params.status) &&
            (!params.from || o.createdAt >= params.from) &&
            (!params.to || o.createdAt <= params.to) &&
            (!params.type || o.type === params.type) &&
            (!params.paymentMethod ||
              o.payments.some((x) => x.kind === 'SALE' && x.method === params.paymentMethod)) &&
            (!q ||
              o.number.toLowerCase().includes(q) ||
              !!o.customer?.name.toLowerCase().includes(q) ||
              (!!digits && digits.length >= 3 && !!o.customer?.phone?.includes(digits)) ||
              o.returns.some((r) => r.number.toLowerCase().includes(q))),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return paginate(items, params.page, params.pageSize);
    },

    get: (id: string) => findOrder(id),

    create: async (body: CreateOrderRequest): Promise<Order> => {
      const loc = await location();
      const m = await me();
      // OFFLINE-01: the id an online try of this sale already used, if any (offline/wrap.ts).
      const id = body.id ?? makeId('ord');
      const kind = await resolveOrderType(body);
      const lines = await resolveLines(body.lines, kind.type);
      const adjustments = await adjustmentsFor(id, body.adjustmentIds);
      const held = body.status === 'HELD';
      const at = iso();
      const order: Order = {
        id,
        number: await nextNumber('ORDER'),
        ...kind,
        status: body.status,
        locationId: loc.id,
        deviceId: m.device?.id ?? null,
        openedByDeviceId: held ? null : (m.device?.id ?? null),
        customer: await customerFor(body.customerId),
        lines,
        adjustments,
        totals: await totalsFor({ lines, adjustments }),
        payments: [],
        returns: [],
        ...(held ? { heldAt: at, ...(body.holdLabel ? { holdLabel: body.holdLabel } : {}) } : {}),
        createdBy: (await actor()).name,
        createdAt: at,
      };
      return saveOrder(order);
    },

    updateLines: async (id: string, body: UpdateOrderLinesRequest): Promise<Order> => {
      const order = await findOrder(id);
      if (order.status !== 'OPEN') throw conflict('Order is not open', { status: order.status });
      // A product + its service type (A-407); an open item by its own line id (A-418).
      const keyOf = (l: {
        id?: string | undefined;
        productId?: string | null | undefined;
        serviceType?: OrderLine['serviceType'];
      }) => (l.productId ? lineKey(l.productId, l.serviceType) : openItemKey(l.id ?? ''));
      body = {
        ...body,
        lines: body.lines.map((l) => (l.openItem && !l.id ? { ...l, id: makeId('ln') } : l)),
      };
      const wanted = new Map(body.lines.map((l) => [keyOf(l), l.quantity]));
      const notes = new Map(body.lines.map((l) => [keyOf(l), l.note]));
      for (const line of order.lines) {
        if (line.quantity > 0 && (wanted.get(keyOf(line)) ?? 0) < line.quantity) {
          throw fail('VERIFICATION_REQUIRED', `${line.name} was reduced without approval`, 428, {
            productId: line.productId,
            reason: 'QUANTITY_REDUCED',
            action: 'pos.item.quantity.decrease',
          });
        }
      }
      const existing = new Set(order.lines.map(keyOf));
      const added = await resolveLines(
        body.lines.filter((l) => !existing.has(keyOf(l))),
        order.type,
      );
      const lines = [
        ...order.lines.map((l) => {
          const note = notes.get(keyOf(l));
          return {
            ...l,
            quantity: wanted.get(keyOf(l)) ?? l.quantity,
            ...(note !== undefined ? { note } : {}),
          };
        }),
        ...added,
      ];
      const adjustments = await adjustmentsFor(order.id, body.adjustmentIds);
      const dropped = order.adjustments.filter((a) => !adjustments.some((x) => x.id === a.id));
      const held = body.status === 'HELD';
      const updated: Order = {
        ...order,
        lines,
        adjustments: [
          ...adjustments,
          ...dropped.map((a) => ({ ...a, status: 'VOIDED' as const })),
        ].filter((a) => a.status === 'ACTIVE'),
        customer:
          body.customerId === undefined ? order.customer : await customerFor(body.customerId),
        ...(order.delivery && body.delivery
          ? { delivery: { ...order.delivery, ...body.delivery } }
          : {}),
        totals: await totalsFor({ lines, adjustments }),
        ...(held
          ? {
              status: 'HELD' as const,
              heldAt: order.heldAt ?? iso(),
              openedByDeviceId: null,
              ...(body.holdLabel ? { holdLabel: body.holdLabel } : {}),
            }
          : {}),
      };
      return saveOrder(updated);
    },

    resume: async (id: string): Promise<Order> => {
      const order = await findOrder(id);
      const device = (await me()).device?.id ?? null;
      if (order.status === 'OPEN' && order.openedByDeviceId && order.openedByDeviceId !== device) {
        throw conflict('Open on another terminal', { openedByDeviceId: order.openedByDeviceId });
      }
      if (order.status !== 'HELD' && order.status !== 'OPEN') {
        throw conflict('Only held sales can be resumed', { status: order.status });
      }
      return saveOrder({ ...order, status: 'OPEN', openedByDeviceId: device });
    },

    release: async (id: string): Promise<Order> => {
      const order = await findOrder(id);
      return saveOrder({ ...order, openedByDeviceId: null });
    },

    bill: async (id: string): Promise<Order> => {
      const order = await findOrder(id);
      if (order.status !== 'OPEN' && order.status !== 'HELD') {
        throw conflict('Order is not open', { status: order.status });
      }
      return saveOrder({ ...order, billPrintedAt: iso() });
    },

    pay: async (id: string, body: PayOrderRequest): Promise<Order> => {
      const order = await findOrder(id);
      if (order.status !== 'OPEN')
        throw conflict('Order is not open for payment', { status: order.status });
      if (!methodOffline[body.method]) throw needsConnection('Bank transfer');
      const methods = (await store.getWhole<PaymentMethodSetting[]>('paymentMethods')) ?? [];
      const setting = methods.find((m) => m.method === body.method);
      if (setting && !setting.enabled) {
        throw fieldError('method', 'validation.methodOff', `${body.method} is turned off`);
      }
      const total = order.totals.total;
      // A-417 split payment: a tender may cover part of what is owed; the order stays OPEN
      // until the payments reach the total.
      const paidBefore = order.payments
        .filter((p) => p.kind === 'SALE' && p.status === 'CAPTURED')
        .reduce((sum, p) => sum + p.amount.amount, 0);
      const due = Math.max(total.amount - paidBefore, 0);
      const tendered = body.method === 'CASH' ? body.tendered?.amount : undefined;
      const amount =
        body.amount?.amount ?? (tendered !== undefined ? Math.min(tendered, due) : due);
      if (amount > due) {
        throw conflict('More than is left to pay', {
          reason: 'PAYMENT_EXCEEDS_DUE',
          amountDue: due,
          amountPaid: paidBefore,
          total: total.amount,
        });
      }
      let extra: Partial<Payment> = {};
      if (body.method === 'CASH') {
        if (tendered === undefined || tendered < amount || amount <= 0) {
          throw fieldError('tendered', 'validation.tenderedShort', 'Not enough cash tendered');
        }
        extra = { tendered: await money(tendered), change: await money(tendered - amount) };
      } else if (body.method === 'CARD') {
        // D13: the card machine's reference is optional offline.
        if (body.reference) extra = { reference: body.reference };
      } else if (body.method === 'CREDIT') {
        if (!order.customer)
          throw fieldError(
            'method',
            'validation.creditNeedsCustomer',
            'Credit sale needs a customer',
          );
        await updateCustomerBalance(order.customer.id, amount);
      }
      const taken = await payment(body.method, await money(amount), 'SALE', {
        ...extra,
        ...(body.id ? { id: body.id } : {}),
      });
      if (body.method === 'CASH') await shiftCash({ sales: amount });
      if (paidBefore + amount < total.amount) {
        return saveOrder({ ...order, payments: [...order.payments, taken] });
      }
      const m = await me();
      const unsent = order.lines.filter((l) => l.quantity > l.sentQuantity);
      const autoSend =
        (order.type === 'TAKEAWAY' || order.type === 'DELIVERY') &&
        unsent.length > 0 &&
        m.features.includes('KOT');
      if (autoSend) {
        await createKots(
          order,
          'SEND',
          unsent.map((line) => ({ line, quantity: line.quantity - line.sentQuantity })),
        );
      }
      const by = (await actor()).name;
      const sent: Order = autoSend
        ? {
            ...order,
            lines: order.lines.map((l) => ({ ...l, sentQuantity: l.quantity })),
            ...(order.delivery
              ? {
                  delivery: {
                    ...order.delivery,
                    status: 'PREPARING',
                    history: [
                      ...(order.delivery.history ?? []),
                      { status: 'PREPARING', at: iso(), by },
                    ],
                  },
                }
              : {}),
          }
        : order;
      const paid: Order = {
        ...sent,
        status: 'PAID',
        paidAt: iso(),
        openedByDeviceId: null,
        payments: [...order.payments, taken],
      };
      if (order.customer) {
        const c = await store.row('customer', order.customer.id);
        if (c) await store.putRows('customer', [{ ...c, lastOrderAt: paid.paidAt ?? null }]);
      }
      return saveOrder(paid);
    },

    cancelItem: async (id: string, lineId: string, body: CancelItemRequest): Promise<Order> => {
      const order = await findOrder(id);
      if (order.status !== 'OPEN' && order.status !== 'HELD') {
        throw conflict('Order is not open', { status: order.status });
      }
      const line = order.lines.find((l) => l.id === lineId);
      if (!line) throw fail('NOT_FOUND', 'Line not found', 404);
      if (body.quantity > line.quantity)
        throw fieldError('quantity', 'validation.required', 'More than on the order');
      const removing = body.quantity === line.quantity;
      const action: SensitiveActionCode = removing
        ? 'pos.item.remove'
        : 'pos.item.quantity.decrease';
      const routed = !!(await lineStation(line));
      const unsent = line.quantity - line.sentQuantity;
      const sentCancelled = routed ? Math.max(0, body.quantity - unsent) : 0;
      if (sentCancelled > 0 && !body.disposition) {
        throw fieldError(
          'disposition',
          'validation.dispositionRequired',
          'Say what happens to the prepared food',
        );
      }
      const { verified } = await spendVerification(body.verification, action);
      if (sentCancelled > 0) {
        await createKots(order, 'CANCEL', [
          {
            line,
            quantity: sentCancelled,
            ...(body.disposition ? { disposition: body.disposition } : {}),
          },
        ]);
      }
      const lines = order.lines.map((l) =>
        l.id === line.id
          ? {
              ...l,
              quantity: l.quantity - body.quantity,
              cancelledQuantity: l.cancelledQuantity + body.quantity,
              sentQuantity: l.sentQuantity - sentCancelled,
            }
          : l,
      );
      const adjustments = removing
        ? order.adjustments.filter((a) => !(a.scope === 'LINE' && a.productId === line.productId))
        : order.adjustments;
      return saveOrder(
        { ...order, lines, adjustments, totals: await totalsFor({ lines, adjustments }) },
        {
          subject: `line:${line.id}:${body.quantity}${body.disposition ? `:${body.disposition}` : ''}`,
          verifiedOffline: verified,
        },
      );
    },

    cancel: async (id: string, body: CancelOrderRequest): Promise<Order> => {
      const order = await findOrder(id);
      if (order.status !== 'OPEN' && order.status !== 'HELD') {
        throw conflict('Only unpaid orders can be cancelled', { status: order.status });
      }
      const sent: { line: OrderLine; quantity: number }[] = [];
      for (const line of order.lines) {
        if (line.sentQuantity > 0 && (await lineStation(line)))
          sent.push({ line, quantity: line.sentQuantity });
      }
      if (sent.length && !body.disposition) {
        throw fieldError(
          'disposition',
          'validation.dispositionRequired',
          'Say what happens to the prepared food',
        );
      }
      const empty =
        order.lines.every((l) => l.quantity === 0) &&
        !order.payments.some((p) => p.status === 'CAPTURED');
      if (!body.verification && !empty) {
        throw fieldError('verification', 'validation.required', 'An approval is required');
      }
      const approved = body.verification
        ? await spendVerification(body.verification, 'pos.order.cancel')
        : undefined;
      if (sent.length && body.disposition) {
        const disposition = body.disposition;
        await createKots(
          order,
          'CANCEL',
          sent.map((s) => ({ ...s, disposition })),
        );
      }
      const a = await actor();
      const by = a.name;
      const updated: Order = {
        ...order,
        ...(order.delivery
          ? {
              delivery: {
                ...order.delivery,
                status: 'CANCELLED',
                history: [
                  ...(order.delivery.history ?? []),
                  { status: 'CANCELLED', at: iso(), by },
                ],
              },
            }
          : {}),
        status: 'CANCELLED',
        openedByDeviceId: null,
        adjustments: [],
        cancellation: approved?.approval ?? {
          reason: { code: 'ALL_ITEMS_REMOVED', label: 'All items removed' },
          approvedBy: { id: a.employeeId ?? (await me()).user.id, fullName: by },
          at: iso(),
        },
      };
      return saveOrder(
        updated,
        approved ? { subject: 'cancel', verifiedOffline: approved.verified } : undefined,
      );
    },

    void: async (id: string, body: OrderApprovalRequest): Promise<Order> => {
      const order = await findOrder(id);
      if (order.status !== 'PAID')
        throw conflict('Only paid invoices can be voided', { status: order.status });
      if (order.returns.length) {
        throw conflict('Return the remaining items instead of voiding', {
          reason: 'ORDER_HAS_RETURNS',
          returns: order.returns.length,
        });
      }
      if (!order.paidAt || new Date(order.paidAt).toDateString() !== now().toDateString()) {
        throw conflict('Only today’s invoices can be voided — use a return instead', {
          reason: 'VOID_WINDOW_EXPIRED',
        });
      }
      const { verified, approval } = await spendVerification(body.verification, 'pos.invoice.void');
      const refunds: Payment[] = [];
      for (const p of order.payments.filter((x) => x.kind === 'SALE' && x.status === 'CAPTURED')) {
        if (p.method === 'CREDIT' && order.customer)
          await updateCustomerBalance(order.customer.id, -p.amount.amount);
        if (p.method === 'CASH') await shiftCash({ refunds: p.amount.amount });
        refunds.push(await payment(p.method, p.amount, 'REFUND'));
      }
      return saveOrder(
        {
          ...order,
          status: 'VOIDED',
          payments: [
            ...order.payments.map((p) =>
              p.kind === 'SALE' ? { ...p, status: 'REFUNDED' as const } : p,
            ),
            ...refunds,
          ],
          cancellation: approval,
        },
        { subject: 'void', verifiedOffline: verified },
      );
    },

    createReturn: async (id: string, body: CreateReturnRequest): Promise<Order> => {
      const order = await findOrder(id);
      if (order.status !== 'PAID')
        throw conflict('Only paid sales can be returned', { status: order.status });
      const days = Math.min((await settings()).returnWindowDays, RECENT_DAYS);
      if (order.paidAt && now().getTime() - new Date(order.paidAt).getTime() > days * 86_400_000) {
        throw conflict(`Returns are accepted within ${days} days`, { reason: 'WINDOW', days });
      }
      const returning = body.lines.map(({ lineId, quantity }) => {
        const line = order.lines.find((l) => l.id === lineId);
        if (!line) throw fail('NOT_FOUND', 'Line not found', 404);
        if (quantity > line.quantity - line.returnedQuantity) {
          throw fieldError('lines', 'validation.returnTooMany', 'More than can be returned', {
            lineId,
          });
        }
        return { line, quantity };
      });
      const { verified, approval } = await spendVerification(body.verification, 'pos.return');
      const lines = order.lines.map((l) => {
        const r = returning.find((x) => x.line.id === l.id);
        return r ? { ...l, returnedQuantity: l.returnedQuantity + r.quantity } : l;
      });
      const fullyReturned = lines.every((l) => l.returnedQuantity >= l.quantity);
      const { perLine, total } = refundFor(order, returning);
      const alreadyRefunded = order.returns.reduce((s, r) => s + r.amount.amount, 0);
      const amount = fullyReturned ? order.totals.total.amount - alreadyRefunded : total;
      const original = order.payments.find((p) => p.kind === 'SALE');
      const method: PaymentMethod =
        body.refundMethod === 'CASH' ? 'CASH' : (original?.method ?? 'CASH');
      if (method === 'BANK_TRANSFER') throw needsConnection('A bank transfer refund');
      if (method === 'CREDIT' && order.customer)
        await updateCustomerBalance(order.customer.id, -amount);
      if (method === 'CASH') await shiftCash({ refunds: amount });
      const ret: OrderReturn = {
        id: makeId('rtn'),
        number: await nextNumber('RETURN'),
        lines: await Promise.all(
          returning.map(async ({ line, quantity }, i) => ({
            lineId: line.id,
            productId: line.productId,
            name: line.name,
            quantity,
            amount: await money(perLine[i] ?? 0),
          })),
        ),
        amount: await money(amount),
        refundMethod: method,
        approval,
        createdAt: iso(),
        createdBy: (await actor()).name,
      };
      const updated: Order = {
        ...order,
        lines,
        returns: [...order.returns, ret],
        payments: [...order.payments, await payment(method, ret.amount, 'REFUND')],
      };
      await saveOrder(updated, {
        subject: `return:${ret.id}${body.restock === false ? ':no-restock' : ''}`,
        verifiedOffline: verified,
      });
      return updated;
    },

    sendToKitchen: async (id: string): Promise<SendToKitchenResponse> => {
      const order = await findOrder(id);
      if (order.status !== 'OPEN' && order.status !== 'HELD') {
        throw conflict('Order is not open', { status: order.status });
      }
      const unsent = order.lines.filter((l) => l.quantity > l.sentQuantity);
      const kots = await createKots(
        order,
        'SEND',
        unsent.map((line) => ({ line, quantity: line.quantity - line.sentQuantity })),
      );
      const updated = await saveOrder({
        ...order,
        lines: order.lines.map((l) => ({ ...l, sentQuantity: l.quantity })),
      });
      return { order: updated, kots };
    },

    receipt: async (id: string) => {
      const order = await findOrder(id);
      const prints = (await store.getMeta<Record<string, number>>('prints')) ?? {};
      return buildLocalReceipt(
        { me: await me(), settings: await settings(), prints: prints[id] ?? 0 },
        order,
      );
    },

    returnReceipt: async (id: string, returnId: string) => {
      const order = await findOrder(id);
      return buildLocalReceipt(
        { me: await me(), settings: await settings(), prints: 0 },
        order,
        returnId,
      );
    },

    print: async (id: string, returnId?: string) => {
      const order = await findOrder(id);
      const s = await settings();
      if (order.status === 'OPEN' || order.status === 'HELD')
        return { printer: s.receiptPrinter, copy: 'BILL' as const };
      if (returnId) return { printer: s.receiptPrinter, copy: 'ORIGINAL' as const };
      const prints = (await store.getMeta<Record<string, number>>('prints')) ?? {};
      const reprint = (prints[id] ?? 0) > 0;
      await store.setMeta('prints', { ...prints, [id]: (prints[id] ?? 0) + 1 });
      return {
        printer: s.receiptPrinter,
        copy: reprint ? ('REPRINT' as const) : ('ORIGINAL' as const),
      };
    },
  };

  // ── everything else the till uses ─────────────────────────────────────────

  const kots = {
    list: async (params: KotListParams = {}): Promise<Kot[]> =>
      (await store.rows('localKot'))
        .filter(
          (k) =>
            (!params.orderId || k.orderId === params.orderId) &&
            (!params.stationId || k.stationId === params.stationId) &&
            (!params.status || k.status === params.status) &&
            (params.includeCompleted || k.status !== 'COMPLETED'),
        )
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    get: async (id: string): Promise<Kot> => {
      const kot = await store.row('localKot', id);
      if (!kot) throw needsConnection('This kitchen ticket');
      return kot;
    },
    print: async (id: string): Promise<Kot> => kots.get(id),
  };

  const tables = {
    list: async (): Promise<RestaurantTable[]> => {
      const open = (await allOrders()).filter((o) => o.status === 'OPEN' || o.status === 'HELD');
      return (await store.rows('table')).map((t) => {
        const mine = open
          .filter((o) => o.table?.id === t.id)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return {
          ...t,
          status: !mine.length
            ? 'FREE'
            : mine.every((o) => o.billPrintedAt)
              ? 'BILLING'
              : 'OCCUPIED',
          orders: mine.map((o) => ({
            id: o.id,
            number: o.number,
            customerName: o.customer?.name ?? null,
            total: o.totals.total,
            itemCount: o.totals.itemCount,
            openedAt: o.createdAt,
            createdBy: o.createdBy,
            unsent: o.lines.reduce((s, l) => s + Math.max(0, l.quantity - l.sentQuantity), 0),
            billPrinted: !!o.billPrintedAt,
          })),
        };
      });
    },
  };

  const adjustments = {
    create: async (body: CreateAdjustmentRequest): Promise<SaleAdjustment> => {
      const loc = await location();
      const m = await me();
      let mode = body.mode;
      let value = body.value;
      let label = body.label;
      if (body.promotionCode) {
        const promo = ((await store.getWhole<Promotion[]>('promotions')) ?? []).find(
          (p) => p.code === body.promotionCode,
        );
        if (!promo) throw fieldError('promotionCode', 'validation.required', 'Unknown promotion');
        mode = promo.mode;
        value = promo.value;
        label = label ?? promo.name;
      }
      if (body.chargeCode && (mode === undefined || value === undefined)) {
        const charge = ((await store.getWhole<ChargeType[]>('chargeTypes')) ?? []).find(
          (c) => c.code === body.chargeCode,
        );
        mode = mode ?? charge?.mode;
        value = value ?? charge?.defaultValue ?? undefined;
        label = label ?? charge?.name;
      }
      if (!mode || value === undefined) {
        throw fieldError('value', 'validation.required', 'Enter an amount');
      }
      const action: SensitiveActionCode =
        body.kind === 'PRICE'
          ? 'pos.price.override'
          : body.kind === 'CHARGE'
            ? 'pos.charge.manage'
            : 'pos.discount.apply';
      // Promotions and automatic charges need no approval, as online.
      const approved = body.verification
        ? await spendVerification(body.verification, action)
        : null;
      if (!approved && !body.promotionCode && body.kind !== 'CHARGE') {
        throw fail(
          'VERIFICATION_REQUIRED',
          'An employee needs to confirm this with their PIN',
          428,
          {
            action,
          },
        );
      }
      const product = body.productId
        ? await store.row('locationProduct', body.productId)
        : undefined;
      const adjustment: SaleAdjustment = {
        id: makeId('adj'),
        kind: body.kind,
        scope: body.scope,
        ...(body.productId ? { productId: body.productId } : {}),
        mode,
        value,
        ...(body.promotionCode ? { promotionCode: body.promotionCode } : {}),
        ...(body.chargeCode ? { chargeCode: body.chargeCode } : {}),
        label:
          label ??
          (body.kind === 'DISCOUNT'
            ? 'Discount'
            : body.kind === 'PRICE'
              ? 'Price change'
              : 'Charge'),
        ...(body.kind === 'PRICE' && product ? { previousValue: product.price.amount } : {}),
        status: 'ACTIVE',
        reason: approved?.approval.reason ?? null,
        approvedBy: approved?.approval.approvedBy ?? null,
        createdBy: (await actor()).name,
        createdAt: iso(),
        locationId: loc.id,
        deviceId: m.device?.id ?? null,
        ...(approved ? { verifiedOffline: approved.verified } : {}),
      };
      await store.putRows('localAdjustment', [adjustment]);
      return adjustment;
    },
    void: async (id: string): Promise<SaleAdjustment> => {
      const a = await store.row('localAdjustment', id);
      if (a) {
        await store.deleteRows('localAdjustment', [id]);
        return { ...a, status: 'VOIDED' };
      }
      // Already on an order: the order's next save leaves it out.
      for (const o of await allOrders()) {
        const found = o.adjustments.find((x) => x.id === id);
        if (found) return { ...found, status: 'VOIDED' };
      }
      throw fail('NOT_FOUND', 'Discount or charge not found', 404);
    },
  };

  const drawer = {
    open: async (body: { verification: SensitiveActionContext }) => {
      const { verified } = await spendVerification(body.verification, 'pos.drawer.open');
      const id = makeId('drw');
      await queue('drawerOpen', id, { eventId: id, verifiedOffline: verified });
      return { id, openedAt: verified.at };
    },
  };

  const customers = {
    list: async (params: CustomerListParams = {}): Promise<CustomerListResponse> => {
      const q = params.search?.trim().toLowerCase();
      // Numbers are kept as +94…: a typed 077… must match without its leading 0 (found on the
      // till 2026-12-09: a customer made offline wasn't found by the number just entered).
      const digits = q?.replace(/\D/g, '').replace(/^0+/, '');
      const phone = params.phone ? normalizePhone(params.phone) : null;
      let items = (await store.rows('customer')).filter(
        (c) =>
          (!params.type || c.type === params.type) &&
          (!params.owes || c.outstanding.amount > 0) &&
          (!phone || c.phones.some((p) => p.number === phone)) &&
          (!q ||
            c.name.toLowerCase().includes(q) ||
            (!!digits && digits.length >= 3 && c.phones.some((p) => p.number.includes(digits)))),
      );
      items =
        params.sort === 'outstanding'
          ? items.sort((a, b) => b.outstanding.amount - a.outstanding.amount)
          : params.sort === 'lastOrder'
            ? items.sort((a, b) => (b.lastOrderAt ?? '').localeCompare(a.lastOrderAt ?? ''))
            : items.sort((a, b) => a.name.localeCompare(b.name));
      const owing = items.filter((c) => c.outstanding.amount > 0);
      return {
        ...paginate(items, params.page, params.pageSize),
        summary: {
          totalOutstanding: await money(owing.reduce((s, c) => s + c.outstanding.amount, 0)),
          owingCount: owing.length,
        },
      };
    },
    get: async (id: string): Promise<CustomerDetail> => {
      const c = await store.row('customer', id);
      if (!c) throw fail('NOT_FOUND', 'Customer not found', 404);
      const paid = (await allOrders()).filter((o) => o.customer?.id === id && o.status === 'PAID');
      const spent = paid.reduce(
        (s, o) => s + o.totals.total.amount - o.returns.reduce((r, x) => r + x.amount.amount, 0),
        0,
      );
      return {
        ...c,
        stats: {
          orderCount: paid.length,
          totalSpent: await money(spent),
          averageOrder: await money(paid.length ? Math.round(spent / paid.length) : 0),
          lastOrderAt: c.lastOrderAt,
        },
      };
    },
    create: async (body: CreateCustomerRequest): Promise<Customer> => {
      const m = await me();
      const phones = (
        body.phones ?? (body.phone ? [{ number: body.phone, primary: true }] : [])
      ).map((p) => ({ ...p, number: normalizePhone(p.number) ?? p.number }));
      for (const p of phones) {
        const taken = (await store.rows('customer')).find((c) =>
          c.phones.some((x) => x.number === p.number),
        );
        if (taken) {
          throw fail('CONFLICT', 'A customer with this phone exists', 409, {
            fieldErrors: { phone: 'validation.phoneTaken' },
            customerId: taken.id,
          });
        }
      }
      const at = iso();
      const customer: Customer = {
        id: makeId('cus') as Customer['id'],
        tenantId: m.tenant.id,
        name: body.name.trim(),
        type: body.type ?? 'REGULAR',
        phones,
        ...(body.address ? { address: body.address } : {}),
        ...(body.deliveryAddress ? { deliveryAddress: body.deliveryAddress } : {}),
        ...(body.notes ? { notes: body.notes } : {}),
        outstanding: await money(0),
        lastOrderAt: null,
        createdAt: at,
        updatedAt: at,
      };
      await store.putRows('customer', [customer]);
      await queue('customer', customer.id, { customer });
      return customer;
    },
    receivePayment: async (id: string, body: ReceiveCustomerPaymentRequest) => {
      const c = await store.row('customer', id);
      if (!c) throw fail('NOT_FOUND', 'Customer not found', 404);
      if (body.method === 'BANK_TRANSFER') throw needsConnection('Bank transfer');
      if (body.amount.amount <= 0 || body.amount.amount > c.outstanding.amount) {
        throw fieldError('amount', 'validation.amountTooHigh', 'More than the customer owes', {
          outstanding: c.outstanding.amount,
        });
      }
      const loc = await location();
      const payment: CustomerPayment = {
        id: makeId('cpay'),
        customerId: id as Customer['id'],
        number: await nextNumber('CUSTOMER_PAYMENT'),
        amount: body.amount,
        method: body.method,
        ...(body.reference ? { reference: body.reference } : {}),
        ...(body.note ? { note: body.note } : {}),
        locationId: loc.id,
        receivedBy: (await actor()).name,
        at: iso(),
      };
      await updateCustomerBalance(id, -body.amount.amount);
      if (body.method === 'CASH') await shiftCash({ sales: body.amount.amount });
      await queue('customerPayment', payment.id, {
        customerId: id as Customer['id'],
        paymentId: payment.id,
        number: payment.number,
        method: body.method,
        amount: body.amount.amount,
        ...(body.reference ? { reference: body.reference } : {}),
        ...(body.note ? { note: body.note } : {}),
        // When the money was taken: the server refuses the record without it (INVALID_DATA,
        // found live 2026-12-09) and dates the customer's statement and the shift by it.
        occurredAt: payment.at,
        shiftId: await currentShiftId(),
      });
      return { payment, customer: (await store.row('customer', id)) ?? c };
    },
  };

  const cashShifts = {
    current: async () => (await store.getWhole<CashShift | null>('currentShift')) ?? null,
    open: async (body: OpenCashShiftRequest): Promise<CashShift> => {
      if (await cashShifts.current()) throw conflict('A shift is already open on this till');
      const employee = await employeeByPin(body.pin);
      const m = await me();
      const loc = await location();
      const zero = await money(0);
      const shift: CashShift = {
        id: makeId('sft'),
        number: await nextNumber('CASH_SHIFT'),
        locationId: loc.id,
        deviceId: m.device?.id ?? '',
        deviceName: m.device?.name ?? '',
        status: 'OPEN',
        openedBy: { employeeId: employee.id, name: employee.fullName },
        openedAt: iso(),
        openingFloat: await money(body.openingFloat),
        events: [],
        cashSales: zero,
        cashRefunds: zero,
        expectedCash: await money(body.openingFloat),
      };
      await store.setWhole('currentShift', shift);
      await queue('shiftOpen', shift.id, {
        shift,
        verifiedOffline: {
          employeeId: employee.id,
          employeeName: employee.fullName,
          action: 'staff.cash.shift.open',
          at: shift.openedAt,
          reasonCode: 'SHIFT_OPEN',
        },
      });
      return shift;
    },
    event: async (id: string, body: CashShiftEventRequest): Promise<CashShift> => {
      const shift = await cashShifts.current();
      if (!shift || shift.id !== id) throw shiftNotOnTill();
      // As online (CASH_OUT_EXCEEDS_DRAWER): no more out than the drawer should hold.
      if (body.type === 'CASH_OUT' && body.amount > shift.expectedCash.amount) {
        throw fail('VALIDATION_FAILED', 'Not that much cash in the drawer', 400, {
          reason: 'CASH_OUT_EXCEEDS_DRAWER',
          expectedCash: shift.expectedCash.amount,
        });
      }
      const amount = await money(body.amount);
      const event = {
        id: makeId('sfe'),
        type: body.type,
        amount,
        note: body.note,
        by: (await actor()).name,
        at: iso(),
      };
      const sign = body.type === 'CASH_IN' ? 1 : -1;
      const updated: CashShift = {
        ...shift,
        events: [...shift.events, event],
        expectedCash: {
          ...shift.expectedCash,
          amount: shift.expectedCash.amount + sign * body.amount,
        },
      };
      await store.setWhole('currentShift', updated);
      await queue('cashEvent', event.id, {
        shiftId: shift.id,
        eventId: event.id,
        type: body.type,
        amount: body.amount,
        note: body.note,
        verifiedOffline: null,
      });
      return updated;
    },
    close: async (id: string, body: CloseCashShiftRequest): Promise<CashShift> => {
      const shift = await cashShifts.current();
      if (!shift || shift.id !== id) throw shiftNotOnTill();
      const employee = await employeeByPin(body.pin);
      const at = iso();
      const closed: CashShift = {
        ...shift,
        status: 'CLOSED',
        closedBy: { employeeId: employee.id, name: employee.fullName },
        closedAt: at,
        countedCash: await money(body.countedCash),
        variance: await money(body.countedCash - shift.expectedCash.amount),
        ...(body.note ? { note: body.note } : {}),
      };
      await store.setWhole('currentShift', null);
      await queue('shiftClose', `${shift.id}:close`, {
        shiftId: shift.id,
        countedCash: body.countedCash,
        ...(body.note ? { note: body.note } : {}),
        expectedCash: shift.expectedCash.amount,
        verifiedOffline: {
          employeeId: employee.id,
          employeeName: employee.fullName,
          action: 'staff.cash.shift.close',
          at,
          reasonCode: 'SHIFT_CLOSE',
        },
      });
      return closed;
    },
  };

  const whole =
    <T>(entity: Parameters<OfflineStore['getWhole']>[0], what: string, fallback?: T) =>
    async (): Promise<T> => {
      const value = await store.getWhole<T>(entity);
      if (value === undefined) {
        if (fallback !== undefined) return fallback;
        throw needsConnection(what);
      }
      return value;
    };

  const reads = {
    me,
    locationProducts: async () =>
      (await store.rows('locationProduct')).sort((a, b) => a.quickPadOrder - b.quickPadOrder),
    categoryTree: whole<CategoryTreeNode[]>('categoryTree', 'Categories', []),
    quickPad: whole<QuickPadLayout | null>('quickPad', 'The Quick Pad', null),
    kitchenStations: whole<KitchenStation[]>('kitchenStations', 'Kitchen stations', []),
    posSettings: settings,
    paymentMethods: whole<PaymentMethodSetting[]>('paymentMethods', 'Payment methods', []),
    chargeTypes: whole<ChargeType[]>('chargeTypes', 'Charges', []),
    promotions: whole<Promotion[]>('promotions', 'Promotions', []),
    reasons: async (action?: string) =>
      ((await store.getWhole<Reason[]>('reasons')) ?? []).filter(
        (r) => !action || !r.appliesTo?.length || r.appliesTo.includes(action),
      ),
    business: whole<BusinessSettings>('business', 'Business settings'),
    employees: async (): Promise<EmployeeSummary[]> =>
      (await store.rows('employee'))
        .filter((e) => e.isActive)
        .map(({ id, code, fullName, jobTitle }) => ({ id, code, fullName, jobTitle })),
  };

  /** D18: someone at the till switches in with their PIN (no server needed). */
  async function switchEmployee(pin: string): Promise<ActiveEmployee> {
    const e = await employeeByPin(pin);
    const active = { id: e.id, fullName: e.fullName };
    await store.setMeta('activeEmployee', active);
    return active;
  }

  return {
    store,
    orders,
    kots,
    tables,
    adjustments,
    drawer,
    customers,
    cashShifts,
    reads,
    verifyEmployee,
    switchEmployee,
    nextNumber,
    noteNumbers,
    queue,
  };
}

/** `number` fields of an API answer (an order, its tickets, a return, a shift), a few levels deep. */
function collectNumbers(value: unknown, out: string[], depth: number): void {
  if (!value || typeof value !== 'object' || depth > 3) return;
  if (Array.isArray(value)) {
    for (const v of value) collectNumbers(v, out, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === 'number' && typeof v === 'string') out.push(v);
    else if (v && typeof v === 'object') collectNumbers(v, out, depth + 1);
  }
}

/** One numbering at a time on this device: the Web Locks API across tabs, else in this tab. */
let localNumbering: Promise<unknown> = Promise.resolve();
function numbersLock<T>(work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks) return locks.request('rbp-offline-numbers', work) as Promise<T>;
  const run = localNumbering.then(work, work);
  localNumbering = run.catch(() => undefined);
  return run;
}

export type OfflineTill = ReturnType<typeof createOfflineTill>;

export function paginate<T>(items: T[], page = 1, pageSize = 25): Paginated<T> {
  const size = Math.max(1, Math.min(pageSize, 500));
  const p = Math.max(1, page);
  return {
    items: items.slice((p - 1) * size, p * size),
    page: p,
    pageSize: size,
    total: items.length,
  };
}

/** Refund for returned units: their net after discounts + their share of service charge and tax. */
export function refundFor(
  order: Order,
  returning: { line: OrderLine; quantity: number }[],
): { perLine: number[]; total: number } {
  const t = order.totals;
  const netOf = (line: OrderLine) =>
    t.lines.find((l) => lineKey(l.productId ?? '', l.serviceType) === orderLineKey(line))?.net
      .amount ?? 0;
  const perLine = returning.map(({ line, quantity }) => {
    const soldNet = netOf(line);
    const remaining = line.quantity - line.returnedQuantity;
    const [share] = allocate(Math.round((soldNet * remaining) / Math.max(line.quantity, 1)), [
      quantity,
      remaining - quantity,
    ]);
    return share ?? 0;
  });
  const serviceBase = order.lines.reduce((s, l) => s + (l.serviceCharge ? netOf(l) : 0), 0);
  const taxBase = order.lines.reduce((s, l) => s + (l.taxMode === 'EXCLUSIVE' ? netOf(l) : 0), 0);
  let total = 0;
  returning.forEach(({ line }, i) => {
    const net = perLine[i] ?? 0;
    const service =
      line.serviceCharge && serviceBase
        ? Math.round((t.serviceCharge.amount * net) / serviceBase)
        : 0;
    const tax =
      line.taxMode === 'EXCLUSIVE' && taxBase ? Math.round((t.tax.amount * net) / taxBase) : 0;
    perLine[i] = net + service + tax;
    total += perLine[i] ?? 0;
  });
  return { perLine, total };
}

export type { OutboxEntry };
