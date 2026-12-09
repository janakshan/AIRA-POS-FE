import type { CashShift, CreateOrderRequest, Order, PayOrderRequest } from '@rbp/types';
import { newId } from '@rbp/utils';
import type { RbpApi } from '../endpoints';
import { ApiError, isApiError } from '../errors';
import type { OfflineTill } from './engine';

/**
 * One API for the till whatever the connection (plan §5.1). Each call the till makes goes to
 * the server while it can be reached and to the till's own engine while it can't:
 *
 * - **Reads** fall back to the local copy when the server can't be reached.
 * - **Writes** go local while the connection monitor says offline. Online writes that fail
 *   for the network are not repeated locally (the server may have saved them): the error shows,
 *   the monitor goes offline, and the next tap is done on the till.
 * - Orders the server returns are remembered, so a sale started online can be finished offline.
 *
 * Calls the till doesn't serve offline are left as they are (they fail with the network error).
 */

export interface OfflineSwitch {
  /** This device is an offline till and the business has offline selling on. */
  enabled: () => boolean;
  /** The connection monitor says offline (or the cashier chose "Work offline"). */
  offline: () => boolean;
  /** A read or write failed because the server couldn't be reached. */
  onUnreachable?: (error: ApiError) => void;
  /**
   * The till's shift as the server has it after an online open / cash event / close
   * (FRONTEND_TICKET_OFFLINE_11), so a shift opened online is known offline.
   */
  shiftChanged?: (shift: CashShift | null) => Promise<void>;
  /**
   * Keep the connection status from flipping back online while a payment is being saved
   * (`ConnectionMonitor.hold`); returns the release (code review #10).
   */
  hold?: () => () => void;
}

/** 422 with `invalid_client_id` on any field: the server won't take the till's own ids. */
export const refusedIds = (error: unknown): boolean =>
  isApiError(error) &&
  error.status === 422 &&
  Object.values(
    ((error.details as { fieldErrors?: Record<string, unknown> } | undefined)?.fieldErrors ??
      {}) as Record<string, unknown>,
  ).some((v) => Array.isArray(v) && v.includes('invalid_client_id'));

export const isUnreachable = (error: unknown): error is ApiError =>
  isApiError(error) &&
  (error.code === 'NETWORK_ERROR' ||
    error.code === 'TIMEOUT' ||
    error.status === 502 ||
    error.status === 503 ||
    error.status === 504) &&
  error.code !== 'SERVER_BUSY';

type Fn = (...args: never[]) => Promise<unknown>;

export function withOfflineTill(online: RbpApi, till: OfflineTill, sw: OfflineSwitch): RbpApi {
  const { store } = till;

  /** Keep what the server said about an order, for finishing it offline later. */
  const remember = async (value: unknown) => {
    const order = (value as { order?: Order })?.order ?? (value as Order);
    if (!order || typeof order !== 'object' || !('lines' in order) || !('status' in order)) return;
    if (await store.row('localOrder', order.id)) return;
    if (order.status === 'OPEN' || order.status === 'HELD') {
      await store.putRows('openOrder', [order]);
    } else {
      await store.deleteRows('openOrder', [order.id]);
      await store.putRows('recentOrder', [order]);
    }
  };

  /** Numbers in an online answer move the till's counters on (FRONTEND_TICKET_OFFLINE_10). */
  const note = (value: unknown) => till.noteNumbers(value).catch(() => undefined);

  /**
   * A sale made on this till that hasn't uploaded yet is only on the till: the server doesn't
   * know it, so it is read and changed on the till even while online (code review #2).
   */
  const onlyOnTill = async (args: unknown[]) =>
    typeof args[0] === 'string' && !!(await store.row('localOrder', args[0]));

  const read = <F extends Fn>(
    serverFn: F,
    localFn: (...args: Parameters<F>) => Promise<unknown>,
    localFirst = false,
  ) =>
    (async (...args: Parameters<F>) => {
      if (!sw.enabled()) return serverFn(...args);
      if (sw.offline()) return localFn(...args);
      if (localFirst && (await onlyOnTill(args))) return localFn(...args);
      try {
        const value = await serverFn(...args);
        await note(value);
        return value;
      } catch (error) {
        if (!isUnreachable(error)) throw error;
        sw.onUnreachable?.(error);
        return localFn(...args);
      }
    }) as unknown as F;

  const write = <F extends Fn>(
    serverFn: F,
    localFn: (...args: Parameters<F>) => Promise<unknown>,
    keep = false,
  ) =>
    (async (...args: Parameters<F>) => {
      if (!sw.enabled()) return serverFn(...args);
      if (sw.offline()) return localFn(...args);
      if (keep && (await onlyOnTill(args))) return localFn(...args);
      try {
        const value = await serverFn(...args);
        if (keep) await remember(value).catch(() => undefined);
        await note(value);
        return value;
      } catch (error) {
        if (isUnreachable(error)) sw.onUnreachable?.(error);
        throw error;
      }
    }) as unknown as F;

  /**
   * OFFLINE-01 (decided 2026-12-09, A-431): an offline till sends ids it made itself when it
   * creates or pays a sale online. When the call hangs and the cashier finishes the sale
   * offline, the same ids are used again, so the upload lands on the same order instead of a
   * second copy. Kept per request (same arguments = same try) until it is answered or refused.
   * A server that refuses the ids (`invalid_client_id`: the till's clock is far out) gets the
   * same request once more without them, so selling online never stops over it.
   */
  const tries = new Map<string, unknown[]>();
  const sameIds = <F extends Fn>(
    kind: string,
    f: F,
    stamp: (...args: Parameters<F>) => unknown[],
  ): F =>
    (async (...args: Parameters<F>) => {
      if (!sw.enabled()) return f(...args);
      const key = kind + JSON.stringify(args);
      const given = (tries.get(key) ?? stamp(...args)) as Parameters<F>;
      tries.set(key, given);
      if (tries.size > 20) tries.delete(tries.keys().next().value as string);
      try {
        const value = await f(...given);
        tries.delete(key);
        return value;
      } catch (error) {
        if (refusedIds(error)) {
          tries.delete(key);
          return f(...args);
        }
        // Unreachable: the try may have landed, so the next one keeps these ids.
        if (!isUnreachable(error)) tries.delete(key);
        throw error;
      }
    }) as unknown as F;

  const withOrderIds = (body: CreateOrderRequest): [CreateOrderRequest] => [
    {
      ...body,
      id: body.id ?? newId('ord'),
      lines: body.lines.map((l) => (l.id ? l : { ...l, id: newId('ln') })),
    },
  ];
  const withPayId = (orderId: string, body: PayOrderRequest): [string, PayOrderRequest] => [
    orderId,
    { ...body, id: body.id ?? newId('pay') },
  ];

  /** Writes with no offline version: a clear "needs the internet" while offline. */
  const onlineOnly = <F extends Fn>(serverFn: F, what: string) =>
    (async (...args: Parameters<F>) => {
      if (sw.enabled() && sw.offline()) {
        throw new ApiError('NEEDS_CONNECTION', `${what} needs the internet`, 503, {
          details: { what },
        });
      }
      return serverFn(...args);
    }) as unknown as F;

  /** An online shift write or read: the till's copy of its shift follows (OFFLINE-11). */
  const shiftWrite = <F extends Fn>(f: F, closes = false): F =>
    (async (...args: Parameters<F>) => {
      const value = await f(...args);
      if (sw.enabled() && !sw.offline() && sw.shiftChanged) {
        const shift = (value as CashShift | null) ?? null;
        await sw.shiftChanged(closes || shift?.status === 'CLOSED' ? null : shift).catch(() => {
          /* the next sync brings it */
        });
      }
      return value;
    }) as unknown as F;

  /** A payment holds the connection status while it is saved. */
  const held = <F extends Fn>(f: F): F =>
    (async (...args: Parameters<F>) => {
      const release = sw.hold?.() ?? (() => undefined);
      try {
        return await f(...args);
      } finally {
        release();
      }
    }) as unknown as F;

  /**
   * Online lists (Sales history, Check Bills) also show this till's sales still waiting to
   * upload, on the first page: the server doesn't have them yet (code review #2).
   */
  const withTillOnly =
    (list: RbpApi['orders']['list']): RbpApi['orders']['list'] =>
    async (params = {}, signal) => {
      const res = await list(params, signal);
      if (!sw.enabled() || sw.offline() || (params.page ?? 1) !== 1) return res;
      const waiting = new Set((await store.rows('localOrder')).map((x) => x.id));
      if (!waiting.size) return res;
      const shown = new Set(res.items.map((x) => x.id));
      const mine = (await till.orders.list({ ...params, page: 1, pageSize: 500 })).items.filter(
        (x) => waiting.has(x.id) && !shown.has(x.id),
      );
      return mine.length
        ? { ...res, items: [...mine, ...res.items], total: res.total + mine.length }
        : res;
    };

  const o = online;
  const t = till;
  return {
    ...o,
    identity: {
      ...o.identity,
      me: read(o.identity.me, () => t.reads.me()),
      verifyEmployee: write(o.identity.verifyEmployee, (b) => t.verifyEmployee(b)),
    },
    reasons: { ...o.reasons, list: read(o.reasons.list, (a) => t.reads.reasons(a)) },
    employees: { ...o.employees, list: read(o.employees.list, () => t.reads.employees()) },
    customers: {
      ...o.customers,
      list: read(o.customers.list, (p) => t.customers.list(p)),
      get: read(o.customers.get, (id) => t.customers.get(id)),
      create: write(o.customers.create, (b) => t.customers.create(b)),
      update: onlineOnly(o.customers.update, 'Editing a customer'),
      receivePayment: write(o.customers.receivePayment, (id, b) =>
        t.customers.receivePayment(id, b),
      ),
    },
    orders: {
      ...o.orders,
      list: withTillOnly(read(o.orders.list, (p) => t.orders.list(p))),
      get: read(o.orders.get, (id) => t.orders.get(id), true),
      create: sameIds(
        'create',
        write(o.orders.create, (b) => t.orders.create(b), true),
        withOrderIds,
      ),
      updateLines: write(o.orders.updateLines, (id, b) => t.orders.updateLines(id, b), true),
      resume: write(o.orders.resume, (id) => t.orders.resume(id), true),
      pay: sameIds(
        'pay',
        write(held(o.orders.pay), (id, b) => t.orders.pay(id, b), true),
        withPayId,
      ),
      cancelItem: write(o.orders.cancelItem, (id, l, b) => t.orders.cancelItem(id, l, b), true),
      cancel: write(o.orders.cancel, (id, b) => t.orders.cancel(id, b), true),
      void: write(o.orders.void, (id, b) => t.orders.void(id, b), true),
      createReturn: write(o.orders.createReturn, (id, b) => t.orders.createReturn(id, b), true),
      receipt: read(o.orders.receipt, (id) => t.orders.receipt(id), true),
      returnReceipt: read(o.orders.returnReceipt, (id, r) => t.orders.returnReceipt(id, r), true),
      sendToKitchen: write(o.orders.sendToKitchen, (id) => t.orders.sendToKitchen(id), true),
      bill: write(o.orders.bill, (id) => t.orders.bill(id), true),
      release: write(o.orders.release, (id) => t.orders.release(id), true),
      print: write(o.orders.print, (id, r) => t.orders.print(id, r), true),
      // Not done offline: a bill made offline is only on the till (code review #1).
      merge: onlineOnly(o.orders.merge, 'Merging bills'),
      split: onlineOnly(o.orders.split, 'Splitting a bill'),
      deliveryStatus: onlineOnly(o.orders.deliveryStatus, 'Delivery status'),
      deliveryAssign: onlineOnly(o.orders.deliveryAssign, 'Assigning a rider'),
    },
    tables: {
      ...o.tables,
      list: read(o.tables.list, () => t.tables.list()),
      transfer: onlineOnly(o.tables.transfer, 'Moving a table'),
    },
    kots: {
      ...o.kots,
      list: read(o.kots.list, (p) => t.kots.list(p)),
      get: read(o.kots.get, (id) => t.kots.get(id)),
      print: write(o.kots.print, (id) => t.kots.print(id)),
    },
    pos: {
      ...o.pos,
      settings: read(o.pos.settings, () => t.reads.posSettings()),
      chargeTypes: read(o.pos.chargeTypes, () => t.reads.chargeTypes()),
      paymentMethods: read(o.pos.paymentMethods, () => t.reads.paymentMethods()),
      promotions: read(o.pos.promotions, () => t.reads.promotions()),
      openDrawer: write(o.pos.openDrawer, (b) => t.drawer.open(b)),
      adjustments: {
        ...o.pos.adjustments,
        create: write(o.pos.adjustments.create, (b) => t.adjustments.create(b)),
        void: write(o.pos.adjustments.void, (id) => t.adjustments.void(id)),
      },
    },
    staff: {
      ...o.staff,
      cashShifts: {
        ...o.staff.cashShifts,
        current: read(shiftWrite(o.staff.cashShifts.current), () => t.cashShifts.current()),
        open: write(shiftWrite(o.staff.cashShifts.open), (b) => t.cashShifts.open(b)),
        event: write(shiftWrite(o.staff.cashShifts.event), (id, b) => t.cashShifts.event(id, b)),
        close: write(shiftWrite(o.staff.cashShifts.close, true), (id, b) =>
          t.cashShifts.close(id, b),
        ),
      },
    },
    tillReports: {
      ...o.tillReports,
      // The X report is the server's: offline the dialog shows the till's own shift figures
      // instead, marked not final (FRONTEND_TICKET_OFFLINE_19).
      x: read(o.tillReports.x, async () => {
        throw new ApiError('NEEDS_CONNECTION', 'The X report needs the internet', 503, {
          details: { what: 'X report', reason: 'X_REPORT_OFFLINE' },
        });
      }),
    },
    settings: {
      ...o.settings,
      business: {
        ...o.settings.business,
        get: read(o.settings.business.get, () => t.reads.business()),
      },
    },
    catalog: {
      ...o.catalog,
      categories: {
        ...o.catalog.categories,
        tree: read(o.catalog.categories.tree, () => t.reads.categoryTree()),
      },
      locationProducts: {
        ...o.catalog.locationProducts,
        list: read(o.catalog.locationProducts.list, () => t.reads.locationProducts()),
      },
      quickPad: {
        ...o.catalog.quickPad,
        get: read(o.catalog.quickPad.get, async () => {
          const layout = await t.reads.quickPad();
          if (!layout)
            throw new ApiError('NEEDS_CONNECTION', 'The Quick Pad needs the internet', 503);
          return layout;
        }),
      },
      kitchenStations: {
        ...o.catalog.kitchenStations,
        list: read(o.catalog.kitchenStations.list, () => t.reads.kitchenStations()),
      },
    },
  };
}
