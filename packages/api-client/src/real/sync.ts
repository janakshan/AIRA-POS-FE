import {
  NUMBER_SCOPES,
  PERMISSIONS,
  type Customer,
  type NumberScope,
  type OfflineEmployee,
  type Order,
  type SyncChange,
  type SyncChangesResponse,
  type SyncSnapshot,
  type SyncTill,
  type Paginated,
  type SyncIssue,
  type SyncIssueRef,
  type TillStatus,
  type SyncWholeEntity,
  type UploadResult,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import { ApiError } from '../errors';
import type { RealContext } from './context';
import { toCustomer } from './customers';
import { compact, p, type Client, type Row } from './http';
import { toOrder } from './mappers/order';
import { toCashShift } from './staff';
import { toFrontendPermissions } from './permissions';
import { OFFLINE_SCHEMA_VERSION } from '../offline/engine';
import { type ServerRecord, toServerRecords } from './sync-upload';

/**
 * Offline selling against the real server (BACKEND_TICKET_OFFLINE_08 / 11 / 12; pos_backend
 * 21199ea). The till only syncs on devices marked offline till (Capability `offlineSelling`).
 *
 * The parts only the sync module knows (cursor, the till's last numbers, staff with their offline
 * PIN checks) come from `/sync/snapshot`; the shop data comes through this adapter's own reads,
 * so the till's copy has exactly the shapes the screens get online. BE-GAP: once the server's
 * snapshot is checked against the live suite, its arrays can replace the separate reads.
 */
/** The server takes at most 50 records an upload (OFFLINE-12). */
const UPLOAD_MAX = 50;
/**
 * And at most 5 MB a request (413): stop a batch at ~4.5 MB, leaving room for the rest of the
 * body (FRONTEND_TICKET_OFFLINE_08).
 */
export const UPLOAD_MAX_BYTES = 4_500_000;

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

/**
 * Upload batches: whole groups (a till record with its parts never apart), at most `max` server
 * records and `maxBytes` of JSON each. A single group over `maxBytes` goes alone.
 */
export function batches<T extends { records: unknown[] }>(
  groups: T[],
  max: number,
  maxBytes = UPLOAD_MAX_BYTES,
): T[][] {
  const out: T[][] = [];
  let current: T[] = [];
  let size = 0;
  let weight = 0;
  for (const g of groups) {
    const w = bytes(g.records);
    if (current.length && (size + g.records.length > max || weight + w > maxBytes)) {
      out.push(current);
      current = [];
      size = 0;
      weight = 0;
    }
    current.push(g);
    size += g.records.length;
    weight += w;
  }
  if (current.length) out.push(current);
  return out;
}

/**
 * The server's answers for one till record's server records → one answer for the till. A part
 * refused for now (retry) leaves the record waiting (no answer): it is sent again whole, and what
 * was saved comes back DUPLICATE.
 */
export function combine(id: string, answers: Row[]): UploadResult | null {
  if (!answers.length) return null;
  const refused = answers.find((a) => a.result === 'REJECTED');
  if (refused) {
    const error = (refused.error ?? {}) as Row;
    if (error.retry === true && answers[0]?.result !== 'REJECTED') return null;
    return {
      id,
      result: 'REJECTED',
      error: {
        code: String(error.code ?? 'SERVER_ERROR'),
        ...(error.message ? { message: String(error.message) } : {}),
        retry: error.retry === true,
      },
    };
  }
  const issues = answers.flatMap((a) =>
    a.result === 'NEEDS_ATTENTION' ? ((a.issues as SyncIssueRef[] | undefined) ?? []) : [],
  );
  if (issues.length) return { id, result: 'NEEDS_ATTENTION', issues };
  const main = String(answers[0]?.result);
  return { id, result: main === 'DUPLICATE' || main === 'MERGED' ? main : 'CREATED' };
}

/** OFFLINE-15: `lastNumbers` on a changes or heartbeat answer, numbers only. */
function lastNumbersOf(res: Row): { lastNumbers?: Partial<Record<NumberScope, number>> } {
  const raw = res.lastNumbers as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object') return {};
  const out: Partial<Record<NumberScope, number>> = {};
  for (const s of NUMBER_SCOPES) {
    const n = raw[s];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) out[s] = n;
  }
  return { lastNumbers: out };
}

/**
 * FRONTEND_TICKET_OFFLINE_21 #6: `GET /orders` has no `version`; the snapshot's own open orders
 * (as `GET /orders/:id`) do. The till sends it back as `baseVersion` when it changes the bill.
 */
export function withVersions(orders: Order[], serverOrders: unknown): Order[] {
  const versions = new Map<string, number>();
  if (Array.isArray(serverOrders)) {
    for (const o of serverOrders as Row[]) {
      if (typeof o?.id === 'string' && typeof o.version === 'number') versions.set(o.id, o.version);
    }
  }
  return orders.map((o) => {
    const version = versions.get(o.id) ?? o.version;
    return version === undefined ? o : { ...o, version };
  });
}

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
    // The server's permission names, like /me's (BE-GAP B7): the offline PIN check uses ours.
    permissions: toFrontendPermissions(
      (row.permissions as string[] | undefined) ?? [],
      PERMISSIONS,
    ),
    offlinePinCheck: typeof row.offlinePinCheck === 'string' ? row.offlinePinCheck : null,
  });

  /** Rows the feed carries in a shape this adapter maps directly. */
  const mapChange = (c: Row): SyncChange | null => {
    const base = { seq: String(c.seq), id: String(c.id) };
    switch (c.entity) {
      case 'openOrder':
      case 'customer':
      case 'employee':
        if (c.op === 'delete') return { ...base, entity: c.entity, op: 'delete', data: null };
        if (c.entity === 'openOrder')
          return {
            ...base,
            entity: 'openOrder',
            op: 'upsert',
            data: toOrder(c.data as Row) as Order,
          };
        if (c.entity === 'customer')
          return {
            ...base,
            entity: 'customer',
            op: 'upsert',
            data: toCustomer(c.data as Row, ctx.currency) as Customer,
          };
        return { ...base, entity: 'employee', op: 'upsert', data: toEmployee(c.data as Row) };
      case 'cashShift':
        // OFFLINE-15: this till's own shift, as GET /staff/cash-shifts/:id.
        return c.op === 'delete'
          ? { ...base, entity: 'cashShift', op: 'delete', data: null }
          : {
              ...base,
              entity: 'cashShift',
              op: 'upsert',
              data: toCashShift(c.data as Row, ctx.currency),
            };
      case 'till':
        if (c.op === 'delete') return null;
        return {
          seq: base.seq,
          id: '*',
          entity: 'till',
          op: 'replace',
          data: toTill(c.data as Row, ctx.me?.device?.id ?? ''),
        };
      default:
        return null;
    }
  };

  /**
   * The rest of the feed (OFFLINE-08) is in the server's shapes. Rather than map each one again,
   * the changed collections are read through this adapter, so the copy keeps the shapes the screens
   * get online. Only a name the feed never sent before asks for a new snapshot.
   */
  const WHOLE_FEED: Record<string, SyncWholeEntity> = {
    category: 'categoryTree',
    kitchenStation: 'kitchenStations',
    paymentMethod: 'paymentMethods',
    chargeType: 'chargeTypes',
    promotion: 'promotions',
    reason: 'reasons',
    quickPad: 'quickPad',
    posSettings: 'posSettings',
    business: 'business',
    me: 'me',
  };
  const ROW_FEED: Record<string, 'locationProduct' | 'table'> = {
    product: 'locationProduct',
    stock: 'locationProduct',
    table: 'table',
  };

  const readWhole = async (entity: SyncWholeEntity, signal?: AbortSignal): Promise<unknown> => {
    const locationId = ctx.me?.currentLocation?.id ?? '';
    switch (entity) {
      case 'categoryTree':
        return real.catalog.categories.tree({ active: true }, signal);
      case 'kitchenStations':
        return real.catalog.kitchenStations.list(locationId, signal).catch(() => []);
      case 'paymentMethods':
        return real.pos.paymentMethods(signal);
      case 'chargeTypes':
        return real.pos.chargeTypes(signal).catch(() => []);
      case 'promotions':
        return real.pos.promotions(signal).catch(() => []);
      case 'reasons':
        return real.reasons.list(undefined, signal);
      case 'quickPad':
        return real.catalog.quickPad
          .get(locationId, ctx.me?.device?.id ?? '', signal)
          .catch(() => null);
      case 'posSettings':
        return real.pos.settings(signal);
      case 'business':
        return real.settings.business.get(signal).catch(() => null);
      case 'me':
        return real.identity.me(signal);
      default:
        throw new ApiError('RESNAPSHOT', 'Take a new snapshot', 410);
    }
  };

  const reload = async (rows: Row[], signal?: AbortSignal): Promise<SyncChange[]> => {
    const whole = new Map<SyncWholeEntity, string>();
    const byRow = new Map<'locationProduct' | 'table', { seq: string; ids: Set<string> }>();
    for (const c of rows) {
      const name = String(c.entity);
      const seq = String(c.seq);
      if (WHOLE_FEED[name]) whole.set(WHOLE_FEED[name], seq);
      else if (ROW_FEED[name]) {
        const entry = byRow.get(ROW_FEED[name]) ?? { seq, ids: new Set<string>() };
        entry.seq = seq;
        entry.ids.add(String(c.id));
        byRow.set(ROW_FEED[name], entry);
      } else throw new ApiError('RESNAPSHOT', 'Take a new snapshot', 410);
    }
    const out: SyncChange[] = [];
    for (const [entity, seq] of whole) {
      out.push({ seq, entity, id: '*', op: 'replace', data: await readWhole(entity, signal) });
    }
    for (const [entity, { seq, ids }] of byRow) {
      const current =
        entity === 'table'
          ? (await real.tables.list(signal)).map((t) => [t.id as string, t] as const)
          : (await real.catalog.locationProducts.list({}, signal)).map(
              (lp) => [lp.productId as string, lp] as const,
            );
      const found = new Map<string, unknown>(current);
      for (const id of ids) {
        const data = found.get(id);
        out.push(
          data === undefined
            ? { seq, entity, id, op: 'delete', data: null }
            : { seq, entity, id, op: 'upsert', data },
        );
      }
    }
    return out;
  };

  const toIssue = (r: Row): SyncIssue => ({
    id: r.id,
    code: r.code,
    severity: r.severity === 'HIGH' || r.severity === 'MEDIUM' ? r.severity : 'LOW',
    recordId: r.recordId,
    recordKind: r.recordKind,
    recordLabel: r.recordNumber ?? r.recordId,
    deviceId: r.deviceId ?? '',
    deviceName: r.deviceName ?? '',
    detail: (r.detail as Record<string, unknown> | null) ?? {},
    status: r.status === 'RESOLVED' ? 'RESOLVED' : 'OPEN',
    createdAt: r.createdAt,
    ...(r.resolvedAt ? { resolvedAt: r.resolvedAt } : {}),
    ...(r.resolvedByName || typeof r.resolvedBy === 'string'
      ? { resolvedBy: { id: r.resolvedByUserId ?? '', name: r.resolvedByName ?? r.resolvedBy } }
      : {}),
    ...(r.note ? { note: r.note } : {}),
  });

  const sync: RbpApi['sync'] = {
    ...real.sync,
    // OFFLINE-12: every active device of the location, with its last heartbeat.
    tills: async (signal) => {
      const rows = await client.get<Row[]>(p('/sync/tills'), {
        query: { locationId: ctx.me?.currentLocation?.id },
        signal,
      });
      return rows.map((d): TillStatus => ({
        deviceId: d.deviceId,
        deviceName: d.name ?? '',
        tillCode: d.tillCode ?? null,
        offlineTill: d.offlineTill === true,
        lastSeenAt: d.lastHeartbeatAt ?? d.lastSeenAt ?? null,
        pendingRecords: Number(d.pendingRecords ?? 0),
        oldestPendingAt: d.oldestPendingAt ?? null,
        offlineReady: (d.offlineReady as Row | null)?.ok === true,
      }));
    },
    // OFFLINE-11: the review list (HIGH first), one page of up to 200.
    issues: async (params = {}, signal) => {
      const res = await client.get<Row>(p('/sync/issues'), {
        query: {
          status: params.status,
          locationId: params.locationId,
          code: params.code,
          deviceId: params.deviceId,
          pageSize: 200,
        },
        signal,
      });
      const items = ((res.items as Row[] | undefined) ?? []).map(toIssue);
      return {
        items,
        page: Number(res.page ?? 1),
        pageSize: Number(res.pageSize ?? items.length),
        total: Number(res.total ?? items.length),
      } as Paginated<SyncIssue>;
    },
    resolveIssue: async (id, note) =>
      toIssue(
        await client.post<Row>(p(`/sync/issues/${encodeURIComponent(id)}/resolve`), { note }),
      ),
    // OFFLINE-12: the server wants the till's clock and the ready checks as an object.
    // OFFLINE-10: with the till's key both go without the session (`X-Device-Key`).
    heartbeat: async (body, auth) => {
      const res = await client.post<Row>(
        p('/sync/heartbeat'),
        compact({
          deviceId: body.deviceId,
          deviceTime: new Date().toISOString(),
          appVersion: body.appVersion.slice(0, 40),
          catalogVersion: body.catalogVersion ?? undefined,
          pendingRecords: body.pendingRecords,
          rejectedRecords: body.rejectedRecords,
          oldestPendingAt: body.oldestPendingAt ?? undefined,
          // The server sets the till's "last upload" from the heartbeat (sync.service.ts).
          lastUploadAt: body.lastUploadAt ?? undefined,
          schemaVersion: OFFLINE_SCHEMA_VERSION,
          offlineReady: compact({
            ok: body.offlineReady,
            checks: body.readyChecks,
            staffWithoutPinCheck: body.staffWithoutPinCheck,
          }),
        }),
        { deviceKey: auth?.deviceKey },
      );
      return {
        serverTime: String(res.serverTime ?? new Date().toISOString()),
        offlineSelling: res.offlineSelling !== false,
        offlineTill: res.offlineTill !== false,
        resnapshot: res.resnapshot === true,
        minAppVersion: typeof res.minAppVersion === 'string' ? res.minAppVersion : null,
        ...lastNumbersOf(res),
      };
    },
    // OFFLINE-11: the till's records in the server's layout (sync-upload.ts), at most 50 server
    // records a call, an order never apart from the returns made on it.
    upload: async (body, auth) => {
      const results: UploadResult[] = [];
      const groups: { id: string; records: ServerRecord[] }[] = [];
      for (const r of body.records) {
        const t = toServerRecords(r);
        if ('refuse' in t)
          results.push({ id: r.id, result: 'REJECTED', error: { ...t.refuse, retry: false } });
        else groups.push({ id: r.id, records: t.records });
      }
      let serverTime = new Date().toISOString();
      for (const batch of batches(groups, UPLOAD_MAX)) {
        const res = await client.post<Row>(
          p('/sync/upload'),
          {
            deviceId: body.deviceId,
            deviceTime: new Date().toISOString(),
            appVersion: body.appVersion.slice(0, 40),
            records: batch.flatMap((g) => g.records),
          },
          { deviceKey: auth?.deviceKey },
        );
        serverTime = String(res.serverTime ?? serverTime);
        const answers = (res.results as Row[] | undefined) ?? [];
        let at = 0;
        for (const g of batch) {
          const mine = answers.slice(at, at + g.records.length);
          at += g.records.length;
          const combined = combine(g.id, mine);
          if (combined) results.push(combined);
        }
      }
      return { serverTime, results };
    },
    snapshot: async (signal, ifNoneMatch) => {
      // OFFLINE-15: a 304 (the ETag still matches) doesn't count against the 30 an hour, and
      // spares the copy's other reads: the feed cursor hasn't moved, so nothing changed.
      let etag: string | null = null;
      const raw = await client.get<Row | undefined>(p('/sync/snapshot'), {
        signal,
        timeoutMs: 120_000,
        ifNoneMatch,
        onResponse: (r) => {
          etag = r.etag;
        },
      });
      if (raw === undefined) return null;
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
        etag,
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
        openOrders: withVersions([...open, ...held], raw.openOrders),
        currentShift,
      };
      return snapshot;
    },
    changes: async (cursor, signal) => {
      const raw = await client.get<Row>(p('/sync/changes'), {
        query: { since: cursor, limit: 500 },
        signal,
      });
      const rows = (raw.changes as Row[] | undefined) ?? [];
      const mapped: SyncChange[] = [];
      const others: Row[] = [];
      for (const c of rows) {
        const change = mapChange(c);
        if (change) mapped.push(change);
        else if (c.entity !== 'till') others.push(c);
      }
      const res: SyncChangesResponse = {
        cursor: String(raw.cursor),
        hasMore: raw.hasMore === true,
        changes: [...mapped, ...(await reload(others, signal))],
        ...lastNumbersOf(raw),
      };
      return res;
    },
  };

  return { sync };
}
