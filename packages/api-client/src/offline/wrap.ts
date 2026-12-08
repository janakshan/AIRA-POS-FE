import type { Order } from '@rbp/types';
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
}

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

  const read = <F extends Fn>(serverFn: F, localFn: (...args: Parameters<F>) => Promise<unknown>) =>
    (async (...args: Parameters<F>) => {
      if (!sw.enabled()) return serverFn(...args);
      if (sw.offline()) return localFn(...args);
      try {
        return await serverFn(...args);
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
      try {
        const value = await serverFn(...args);
        if (keep) await remember(value).catch(() => undefined);
        return value;
      } catch (error) {
        if (isUnreachable(error)) sw.onUnreachable?.(error);
        throw error;
      }
    }) as unknown as F;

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
      list: read(o.orders.list, (p) => t.orders.list(p)),
      get: read(o.orders.get, (id) => t.orders.get(id)),
      create: write(o.orders.create, (b) => t.orders.create(b), true),
      updateLines: write(o.orders.updateLines, (id, b) => t.orders.updateLines(id, b), true),
      resume: write(o.orders.resume, (id) => t.orders.resume(id), true),
      pay: write(o.orders.pay, (id, b) => t.orders.pay(id, b), true),
      cancelItem: write(o.orders.cancelItem, (id, l, b) => t.orders.cancelItem(id, l, b), true),
      cancel: write(o.orders.cancel, (id, b) => t.orders.cancel(id, b), true),
      void: write(o.orders.void, (id, b) => t.orders.void(id, b), true),
      createReturn: write(o.orders.createReturn, (id, b) => t.orders.createReturn(id, b), true),
      receipt: read(o.orders.receipt, (id) => t.orders.receipt(id)),
      returnReceipt: read(o.orders.returnReceipt, (id, r) => t.orders.returnReceipt(id, r)),
      sendToKitchen: write(o.orders.sendToKitchen, (id) => t.orders.sendToKitchen(id), true),
      bill: write(o.orders.bill, (id) => t.orders.bill(id), true),
      release: write(o.orders.release, (id) => t.orders.release(id), true),
      print: write(o.orders.print, (id, r) => t.orders.print(id, r)),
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
        current: read(o.staff.cashShifts.current, () => t.cashShifts.current()),
        open: write(o.staff.cashShifts.open, (b) => t.cashShifts.open(b)),
        event: write(o.staff.cashShifts.event, (id, b) => t.cashShifts.event(id, b)),
        close: write(o.staff.cashShifts.close, (id, b) => t.cashShifts.close(id, b)),
      },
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
