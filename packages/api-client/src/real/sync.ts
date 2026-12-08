import type {
  Customer,
  NumberScope,
  OfflineEmployee,
  Order,
  SyncChange,
  SyncChangesResponse,
  SyncSnapshot,
  SyncTill,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import { ApiError } from '../errors';
import type { RealContext } from './context';
import { toCustomer } from './customers';
import { p, type Client, type Row } from './http';
import { toOrder } from './mappers/order';

/**
 * Offline selling against the real server (BACKEND_TICKET_OFFLINE_08 / 11 / 12). Not on the
 * server yet: the till only syncs on devices marked offline till, which the server can't mark
 * until OFFLINE_01 ships, so nothing calls these today (Capability `offlineSelling`).
 *
 * The parts only the sync module knows (cursor, the till's last numbers, staff with their offline
 * PIN checks) come from `/sync/snapshot`; the shop data comes through this adapter's own reads,
 * so the till's copy has exactly the shapes the screens get online. BE-GAP: once the server's
 * snapshot is checked against the live suite, its arrays can replace the separate reads.
 */
export function realSync(client: Client, ctx: RealContext, real: RbpApi) {
  const all = async <T>(
    load: (page: number) => Promise<{ items: T[]; total: number }>,
  ): Promise<T[]> => {
    const out: T[] = [];
    for (let page = 1; page < 500; page++) {
      const res = await load(page);
      out.push(...res.items);
      if (out.length >= res.total || !res.items.length) break;
    }
    return out;
  };

  const toTill = (row: Row | undefined, deviceId: string): SyncTill => ({
    deviceId: row?.deviceId ?? deviceId,
    tillCode: row?.tillCode ?? null,
    offlineTill: row?.offlineTill === true,
    lastNumbers: {
      ORDER: 0,
      KOT: 0,
      RETURN: 0,
      CUSTOMER_PAYMENT: 0,
      CASH_SHIFT: 0,
      ...((row?.lastNumbers as Partial<Record<NumberScope, number>> | undefined) ?? {}),
    },
  });

  const toEmployee = (row: Row): OfflineEmployee => ({
    id: row.id,
    code: row.code ?? '',
    fullName: row.fullName ?? row.name ?? '',
    jobTitle: row.jobTitle ?? '',
    isActive: row.isActive !== false,
    locationIds: (row.locationIds as string[] | undefined) ?? [],
    permissions: (row.permissions as string[] | undefined) ?? [],
    offlinePinCheck: typeof row.offlinePinCheck === 'string' ? row.offlinePinCheck : null,
  });

  /** Rows the adapter can map; anything else asks for a new snapshot. */
  const mapChange = (c: Row): SyncChange => {
    const base = { seq: String(c.seq), id: String(c.id) };
    if (c.op === 'delete') return { ...base, entity: c.entity, op: 'delete', data: null };
    switch (c.entity) {
      case 'openOrder':
        return {
          ...base,
          entity: 'openOrder',
          op: 'upsert',
          data: toOrder(c.data as Row) as Order,
        };
      case 'customer':
        return {
          ...base,
          entity: 'customer',
          op: 'upsert',
          data: toCustomer(c.data as Row, ctx.currency) as Customer,
        };
      case 'employee':
        return { ...base, entity: 'employee', op: 'upsert', data: toEmployee(c.data as Row) };
      case 'till':
        return {
          seq: base.seq,
          id: '*',
          entity: 'till',
          op: 'replace',
          data: toTill(c.data as Row, ctx.me?.device?.id ?? ''),
        };
      default:
        throw new ApiError('RESNAPSHOT', 'Take a new snapshot', 410);
    }
  };

  const sync: RbpApi['sync'] = {
    ...real.sync,
    snapshot: async (signal) => {
      const raw = await client.get<Row>(p('/sync/snapshot'), { signal, timeoutMs: 120_000 });
      const me = await real.identity.me(signal);
      const location = me.currentLocation;
      if (!location) throw new ApiError('VALIDATION_FAILED', 'Choose a location first', 400);
      const deviceId = me.device?.id ?? '';
      const [
        locationProducts,
        categoryTree,
        quickPad,
        kitchenStations,
        tables,
        posSettings,
        paymentMethods,
        chargeTypes,
        promotions,
        reasons,
        business,
        customers,
        open,
        held,
        currentShift,
      ] = await Promise.all([
        real.catalog.locationProducts.list({}, signal),
        real.catalog.categories.tree({ active: true }, signal),
        real.catalog.quickPad.get(location.id, deviceId, signal).catch(() => null),
        real.catalog.kitchenStations.list(location.id, signal).catch(() => []),
        real.tables.list(signal).catch(() => []),
        real.pos.settings(signal),
        real.pos.paymentMethods(signal),
        real.pos.chargeTypes(signal).catch(() => []),
        real.pos.promotions(signal).catch(() => []),
        real.reasons.list(undefined, signal),
        real.settings.business.get(signal).catch(() => null),
        all((page) => real.customers.list({ page, pageSize: 100 }, signal)),
        all((page) => real.orders.list({ status: 'OPEN', page, pageSize: 100 }, signal)),
        all((page) => real.orders.list({ status: 'HELD', page, pageSize: 100 }, signal)),
        real.staff.cashShifts.current(signal).catch(() => null),
      ]);
      const snapshot: SyncSnapshot = {
        schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1,
        cursor: String(raw.cursor),
        generatedAt: raw.generatedAt ?? new Date().toISOString(),
        catalogVersion: String(raw.catalogVersion ?? ''),
        me,
        till: toTill(raw.till as Row | undefined, deviceId),
        locationProducts,
        categoryTree,
        quickPad,
        kitchenStations,
        tables,
        posSettings,
        paymentMethods,
        chargeTypes,
        promotions,
        reasons,
        business,
        employees: ((raw.employees as Row[] | undefined) ?? []).map(toEmployee),
        customers,
        openOrders: [...open, ...held],
        currentShift,
      };
      return snapshot;
    },
    changes: async (cursor, signal) => {
      const raw = await client.get<Row>(p('/sync/changes'), {
        query: { since: cursor, limit: 500 },
        signal,
      });
      const res: SyncChangesResponse = {
        cursor: String(raw.cursor),
        hasMore: raw.hasMore === true,
        changes: ((raw.changes as Row[] | undefined) ?? []).map(mapChange),
      };
      return res;
    },
  };

  return { sync };
}
