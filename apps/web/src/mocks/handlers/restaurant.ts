import type { DeliveryStatus, Kot, OrderLine, RestaurantTable } from '@rbp/types';
import { formatMoney, newId, nowIso } from '@rbp/utils';
import {
  kotItemDispositionSchema,
  mergeOrdersSchema,
  splitOrderSchema,
  tableSchema,
  transferTableSchema,
} from '@rbp/validation';
import { http, HttpResponse } from 'msw';
import { recordAudit, requireVerifiedAction } from '../audit';
import { type MockContext, requireFeature, requirePermission, resolveContext } from '../context';
import { db } from '../db';
import { withDeliveryStatus } from '../delivery';
import { API, handle, MockHttpError, parseBody } from '../http';
import {
  createKots,
  findOrder,
  freeTable,
  locationOf,
  nextNumber,
  type OrderRecord,
  publicOrder,
  requireSeller,
  routedHere,
  save,
  totalsFor,
} from './orders';

/** P3 Restaurant / KOT: tables (REST-001), sending to the kitchen, KOT lifecycle (KOT-001…004). */

const conflict = (message: string, details = {}) =>
  new MockHttpError('CONFLICT', 409, message, details);

/** Waiters (table staff) or cashiers. */
function requireTableStaff(ctx: MockContext) {
  requireFeature(ctx, 'TABLE_MANAGEMENT');
  if (!ctx.permissions.has('restaurant.table.manage')) requireSeller(ctx);
}

/**
 * Setting tables up is back-office work: the server's `restaurant.table.manage` (which waiters
 * hold to work tables) plus `catalog.manage`, like setting up the menu (A-399).
 */
function requireTableSetup(ctx: MockContext) {
  requireFeature(ctx, 'TABLE_MANAGEMENT');
  requirePermission(ctx, 'restaurant.table.manage');
  requirePermission(ctx, 'catalog.manage');
}

const tableNameTaken = () =>
  new MockHttpError('VALIDATION_FAILED', 400, 'A table with this name already exists here', {
    fieldErrors: { name: 'validation.nameTaken' },
  });

function requireKitchenView(ctx: MockContext) {
  requireFeature(ctx, 'KOT');
  if (!ctx.permissions.has('kot.view')) requireSeller(ctx);
}

/** Automatic moves (kitchen) go forward only. */
const setDeliveryStatus = (order: OrderRecord, status: DeliveryStatus, by = 'Kitchen') =>
  withDeliveryStatus(order, status, by);

const tenantKots = (ctx: MockContext) =>
  db
    .get()
    .kots.filter((k) => k.tenantId === ctx.me.tenant.id && k.locationId === locationOf(ctx).id);

function findKot(ctx: MockContext, id: string) {
  const kot = tenantKots(ctx).find((k) => k.id === id);
  if (!kot) throw new MockHttpError('NOT_FOUND', 404, 'KOT not found');
  return kot;
}

const publicKot = ({ tenantId: _t, ...k }: Kot & { tenantId: string }): Kot => k;

function moveKot(ctx: MockContext, id: string, from: Kot['status'][], to: Kot['status']) {
  requireFeature(ctx, 'KOT');
  requirePermission(ctx, 'kot.manage');
  const kot = findKot(ctx, id);
  if (!from.includes(kot.status)) throw conflict(`KOT is ${kot.status}`, { status: kot.status });
  const at = nowIso();
  const updated = {
    ...kot,
    status: to,
    ...(to === 'PREPARING' ? { startedAt: at } : {}),
    ...(to === 'READY' ? { readyAt: at } : {}),
    ...(to === 'COMPLETED' ? { completedAt: at } : {}),
  };
  db.update((d) => {
    d.kots = d.kots.map((k) => (k.id === kot.id ? updated : k));
  });
  // A delivery is ready once every kitchen ticket for it is ready.
  const order = db.get().orders.find((o) => o.id === kot.orderId);
  if (order?.type === 'DELIVERY' && (to === 'READY' || to === 'COMPLETED')) {
    const tickets = db.get().kots.filter((k) => k.orderId === order.id && k.kind === 'SEND');
    if (tickets.every((k) => k.status === 'READY' || k.status === 'COMPLETED')) {
      save(setDeliveryStatus(order, 'READY'));
    }
  }
  return publicKot(updated);
}

const isOpen = (o: OrderRecord) => o.status === 'OPEN' || o.status === 'HELD';
const hasPayments = (o: OrderRecord) => o.payments.some((x) => x.status === 'CAPTURED');
const sameLine = (a: OrderLine, b: OrderLine) =>
  a.productId === b.productId && (a.serviceType ?? null) === (b.serviceType ?? null);

/** The order's active adjustments, as the db holds them now. */
function activeAdjustments(ctx: MockContext, orderId: string) {
  return db
    .get()
    .adjustments.filter(
      (a) => a.orderId === orderId && a.tenantId === ctx.me.tenant.id && a.status === 'ACTIVE',
    )
    .map(({ tenantId: _t, orderId: _o, ...a }) => a);
}

/** REST-001: tables with their live state, derived from open orders. */
function liveTables(ctx: MockContext): RestaurantTable[] {
  const state = db.get();
  const open = state.orders.filter(
    (o) =>
      o.tenantId === ctx.me.tenant.id && (o.status === 'OPEN' || o.status === 'HELD') && o.table,
  );
  const tables: RestaurantTable[] = state.restaurantTables
    .filter((t) => t.tenantId === ctx.me.tenant.id && t.locationId === locationOf(ctx).id)
    .map((t) => {
      const orders = open
        .filter((o) => o.table?.id === t.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return {
        id: t.id,
        locationId: locationOf(ctx).id,
        name: t.name,
        area: t.area,
        seats: t.seats,
        status: !orders.length
          ? 'FREE'
          : orders.every((o) => o.billPrintedAt)
            ? 'BILLING'
            : 'OCCUPIED',
        orders: orders.map((order) => ({
          id: order.id,
          number: order.number,
          customerName: order.customer?.name ?? null,
          total: order.totals.total,
          itemCount: order.totals.itemCount,
          openedAt: order.createdAt,
          createdBy: order.createdBy,
          // Only items with a kitchen station are ever sent (same rule as the POS).
          unsent: order.lines
            .filter((l) => !!l.productId && routedHere(ctx, l.productId))
            .reduce((s, l) => s + Math.max(0, l.quantity - l.sentQuantity), 0),
          billPrinted: !!order.billPrintedAt,
        })),
      };
    });
  return tables;
}

export const restaurantHandlers = [
  http.get(
    `${API}/tables`,
    handle(({ request }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireTableStaff(ctx);
      return HttpResponse.json(liveTables(ctx));
    }),
  ),

  /** REST-001 set-up: add a table at the current location (audited). Names are unique here. */
  http.post(
    `${API}/tables`,
    handle(async ({ request }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireTableSetup(ctx);
      const input = await parseBody(request, tableSchema);
      const locationId = locationOf(ctx).id;
      const here = db
        .get()
        .restaurantTables.filter(
          (t) => t.tenantId === ctx.me.tenant.id && t.locationId === locationId,
        );
      if (here.some((t) => t.name.toLowerCase() === input.name.toLowerCase()))
        throw tableNameTaken();
      const table = { id: newId('tbl'), tenantId: ctx.me.tenant.id, locationId, ...input };
      db.update((d) => {
        d.restaurantTables.push(table);
      });
      recordAudit(ctx, {
        action: 'restaurant.table.create',
        entity: 'table',
        entityId: table.id,
        entityLabel: `${table.name} · ${table.area} · ${locationOf(ctx).name}`,
        before: null,
        after: input,
      });
      return HttpResponse.json(
        liveTables(ctx).find((t) => t.id === table.id),
        { status: 201 },
      );
    }),
  ),

  /** Rename, move to another area or change seats. Tables are never deleted. */
  http.patch(
    `${API}/tables/:id`,
    handle(async ({ request, params }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireTableSetup(ctx);
      const input = await parseBody(request, tableSchema.partial());
      const table = db
        .get()
        .restaurantTables.find((t) => t.id === params.id && t.tenantId === ctx.me.tenant.id);
      if (!table) throw new MockHttpError('NOT_FOUND', 404, 'Table not found');
      if (
        input.name !== undefined &&
        db
          .get()
          .restaurantTables.some(
            (t) =>
              t.id !== table.id &&
              t.tenantId === table.tenantId &&
              t.locationId === table.locationId &&
              t.name.toLowerCase() === input.name!.toLowerCase(),
          )
      )
        throw tableNameTaken();
      const before = { name: table.name, area: table.area, seats: table.seats };
      db.update((d) => {
        d.restaurantTables = d.restaurantTables.map((t) =>
          t.id === table.id ? { ...t, ...input } : t,
        );
      });
      // Open bills show the table's name: keep it in step with a rename.
      if (input.name !== undefined && input.name !== table.name) {
        db.update((d) => {
          for (const o of d.orders)
            if (o.table?.id === table.id) o.table = { ...o.table, name: input.name! };
        });
      }
      recordAudit(ctx, {
        action: 'restaurant.table.update',
        entity: 'table',
        entityId: table.id,
        entityLabel: `${input.name ?? table.name} · ${locationOf(ctx).name}`,
        before,
        after: { ...before, ...input },
      });
      return HttpResponse.json(liveTables(ctx).find((t) => t.id === table.id));
    }),
  ),

  /** REST-004: move one of a table's bills to a free table — or any table when shared (PIN + reason, audited). */
  http.post(
    `${API}/tables/:id/transfer`,
    handle(async ({ request, params }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireTableStaff(ctx);
      const input = await parseBody(request, transferTableSchema);
      const onTable = db
        .get()
        .orders.filter(
          (o) =>
            o.tenantId === ctx.me.tenant.id &&
            o.table?.id === params.id &&
            (o.status === 'OPEN' || o.status === 'HELD'),
        );
      if (!onTable.length) throw conflict('No open order on this table', { reason: 'TABLE_FREE' });
      // A shared table can hold several bills: say which one moves.
      if (!input.orderId && onTable.length > 1)
        throw conflict('Choose which bill to move', { reason: 'ORDER_REQUIRED' });
      const order = input.orderId ? onTable.find((o) => o.id === input.orderId) : onTable[0];
      if (!order) throw conflict('That bill is not on this table', { reason: 'TABLE_FREE' });
      if (input.toTableId === params.id)
        throw conflict('The bill is already on this table', { reason: 'SAME_TABLE' });
      const to = freeTable(ctx, input.toTableId);
      const verified = requireVerifiedAction(ctx, input.verification, 'restaurant.table.transfer');
      const updated: OrderRecord = { ...order, table: to };
      save(updated);
      db.update((d) => {
        for (const k of d.kots)
          if (k.orderId === order.id && k.status !== 'COMPLETED') k.table = to.name;
      });
      recordAudit(ctx, {
        action: 'restaurant.table.transfer',
        entity: 'order',
        entityId: order.id,
        entityLabel: `${order.number} · table ${order.table?.name} → ${to.name}`,
        before: { table: order.table?.name },
        after: { table: to.name },
        verified,
      });
      return HttpResponse.json(publicOrder(updated));
    }),
  ),

  /**
   * A-419 merge (BACKEND_TICKET_OFFLINE_04, plain mock): the other bills' items join this one, the
   * other bills close as CANCELLED with `mergedIntoOrderId` (no stock, no cancel audit) and their
   * tables are free. The till shows one line per product, so the same product's lines are added
   * together here. Bill-wide discounts / charges of the other bills are removed.
   */
  http.post(
    `${API}/orders/:id/merge`,
    handle(async ({ request, params }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireTableStaff(ctx);
      const input = await parseBody(request, mergeOrdersSchema);
      const target = findOrder(ctx, String(params.id));
      const ids = [...new Set(input.sourceOrderIds)].filter((id) => id !== target.id);
      if (!ids.length) throw conflict('Choose another bill to merge', { reason: 'SAME_ORDER' });
      const sources = ids.map((id) => findOrder(ctx, id));
      for (const o of [target, ...sources]) {
        if (!isOpen(o)) throw conflict(`${o.number} is not open`, { status: o.status });
        if (hasPayments(o))
          throw conflict(`${o.number} has a payment`, {
            reason: 'MERGE_HAS_PAYMENTS',
            orderId: o.id,
            number: o.number,
          });
      }
      // Manager PIN + reason, as for moving a bill to another table (BACKEND_TICKET_OFFLINE_04).
      const verified = requireVerifiedAction(ctx, input.verification, 'restaurant.table.merge');

      const lines = target.lines.map((l) => ({ ...l }));
      /** Source line id → the target line it now lives in (for the kitchen tickets). */
      const lineIds = new Map<string, string>();
      for (const src of sources) {
        for (const l of src.lines) {
          const same = lines.find((x) => sameLine(x, l));
          if (!same) {
            lines.push({ ...l });
            continue;
          }
          lineIds.set(l.id, same.id);
          same.quantity += l.quantity;
          same.cancelledQuantity += l.cancelledQuantity;
          same.returnedQuantity += l.returnedQuantity;
          same.sentQuantity += l.sentQuantity;
          if (l.note && l.note !== same.note)
            same.note = [same.note, l.note].filter(Boolean).join(' · ');
        }
      }
      const voided: { id: string; label: string }[] = [];
      db.update((d) => {
        for (const a of d.adjustments) {
          if (!a.orderId || !ids.includes(a.orderId) || a.status !== 'ACTIVE') continue;
          if (a.scope === 'LINE') a.orderId = target.id;
          else {
            a.status = 'VOIDED';
            voided.push({ id: a.id, label: a.label });
          }
        }
        for (const k of d.kots) {
          if (!ids.includes(k.orderId)) continue;
          k.orderId = target.id;
          k.orderNumber = target.number;
          k.table = target.table?.name ?? k.table;
          k.items = k.items.map((i) => ({ ...i, lineId: lineIds.get(i.lineId) ?? i.lineId }));
        }
      });
      const adjustments = activeAdjustments(ctx, target.id);
      const updated: OrderRecord = {
        ...target,
        lines,
        adjustments,
        totals: totalsFor(ctx, { lines, adjustments, locationId: target.locationId }),
      };
      save(updated);
      const merged = sources.map((src) => {
        const closed: OrderRecord = {
          ...src,
          status: 'CANCELLED',
          lines: [],
          adjustments: [],
          totals: totalsFor(ctx, { lines: [], adjustments: [], locationId: src.locationId }),
          openedByDeviceId: null,
          mergedIntoOrderId: target.id,
        };
        save(closed);
        return {
          id: src.id,
          number: src.number,
          status: 'CANCELLED' as const,
          mergedIntoOrderId: target.id,
        };
      });
      recordAudit(ctx, {
        action: 'pos.order.merge',
        entity: 'order',
        entityId: target.id,
        entityLabel: `${sources
          .map((o) => `${o.number}${o.table ? ` (${o.table.name})` : ''}`)
          .join(', ')} → ${target.number}${target.table ? ` (${target.table.name})` : ''}`,
        before: { orders: [target, ...sources].map((o) => o.number) },
        after: { order: target.number, total: updated.totals.total },
        verified,
      });
      return HttpResponse.json({
        order: publicOrder(updated),
        merged,
        ...(voided.length ? { voidedAdjustments: voided } : {}),
      });
    }),
  ),

  /**
   * A-419 split (plain mock): the chosen quantities move to a new bill with its own number, on
   * the same table unless another is given. Kitchen quantities move with them (nothing is sent
   * again); discounts stay on the original bill unless the whole line moves.
   */
  http.post(
    `${API}/orders/:id/split`,
    handle(async ({ request, params }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireSeller(ctx);
      const input = await parseBody(request, splitOrderSchema);
      const source = findOrder(ctx, String(params.id));
      if (!isOpen(source))
        throw conflict(`${source.number} is not open`, { status: source.status });
      if (hasPayments(source))
        throw conflict(`${source.number} has a payment`, {
          reason: 'SPLIT_HAS_PAYMENTS',
          orderId: source.id,
          number: source.number,
        });
      const moving = new Map<string, { quantity: number; newLineId?: string }>();
      for (const l of input.lines) {
        const prev = moving.get(l.lineId);
        const newLineId = l.newLineId ?? prev?.newLineId;
        moving.set(l.lineId, {
          quantity: (prev?.quantity ?? 0) + l.quantity,
          ...(newLineId ? { newLineId } : {}),
        });
      }
      for (const [lineId, { quantity }] of moving) {
        const line = source.lines.find((l) => l.id === lineId);
        if (!line || quantity > line.quantity)
          throw new MockHttpError('VALIDATION_FAILED', 400, 'Not that many on the bill', {
            lineId,
          });
      }
      const left =
        source.lines.reduce((n, l) => n + l.quantity, 0) -
        [...moving.values()].reduce((n, m) => n + m.quantity, 0);
      if (left <= 0)
        throw new MockHttpError('VALIDATION_FAILED', 422, 'The bill must keep at least one item', {
          reason: 'SPLIT_TAKES_EVERYTHING',
        });

      const newLines: OrderLine[] = [];
      const kept: OrderLine[] = [];
      for (const line of source.lines) {
        const move = moving.get(line.id);
        if (!move) {
          kept.push(line);
          continue;
        }
        const sent = Math.min(line.sentQuantity, move.quantity);
        newLines.push({
          ...line,
          id: move.newLineId ?? newId('ln'),
          quantity: move.quantity,
          cancelledQuantity: 0,
          returnedQuantity: 0,
          sentQuantity: sent,
        });
        const rest = {
          ...line,
          quantity: line.quantity - move.quantity,
          sentQuantity: line.sentQuantity - sent,
        };
        if (rest.quantity > 0 || rest.cancelledQuantity > 0) kept.push(rest);
      }

      const id = input.newOrderId ?? newId('ord');
      // A product that left the bill completely takes its own discounts / price changes along.
      const gone = new Set(
        newLines
          .filter((l) => !kept.some((k) => sameLine(k, l) && k.quantity > 0))
          .map((l) => l.productId),
      );
      db.update((d) => {
        for (const a of d.adjustments)
          if (
            a.orderId === source.id &&
            a.status === 'ACTIVE' &&
            a.scope === 'LINE' &&
            a.productId &&
            gone.has(a.productId)
          )
            a.orderId = id;
      });
      const table =
        input.tableId === undefined || input.tableId === source.table?.id
          ? source.table
          : input.tableId === null
            ? null
            : freeTable(ctx, input.tableId);
      const sourceAdjustments = activeAdjustments(ctx, source.id);
      const createdAdjustments = activeAdjustments(ctx, id);
      const updated: OrderRecord = {
        ...source,
        lines: kept,
        adjustments: sourceAdjustments,
        totals: totalsFor(ctx, {
          lines: kept,
          adjustments: sourceAdjustments,
          locationId: source.locationId,
        }),
      };
      save(updated);
      const created: OrderRecord = {
        id,
        tenantId: ctx.me.tenant.id,
        number: nextNumber(ctx),
        type: source.type,
        status: 'OPEN',
        table,
        delivery: source.delivery,
        locationId: source.locationId,
        deviceId: ctx.me.device?.id ?? null,
        openedByDeviceId: null,
        customer: source.customer,
        lines: newLines,
        adjustments: createdAdjustments,
        totals: totalsFor(ctx, {
          lines: newLines,
          adjustments: createdAdjustments,
          locationId: source.locationId,
        }),
        payments: [],
        returns: [],
        createdBy: ctx.me.user.displayName,
        createdAt: nowIso(),
        splitFromOrderId: source.id,
      };
      save(created);
      for (const o of [updated, created])
        recordAudit(ctx, {
          action: 'pos.order.split',
          entity: 'order',
          entityId: o.id,
          entityLabel: `${source.number} → ${created.number} · ${newLines
            .map((l) => `${l.name} ×${l.quantity}`)
            .join(', ')}`,
          before: o === updated ? { total: source.totals.total } : null,
          after: { total: o.totals.total },
        });
      return HttpResponse.json(
        { source: publicOrder(updated), created: publicOrder(created) },
        { status: 201 },
      );
    }),
  ),

  /** Send everything not yet sent: one KOT per kitchen station; each round is a new KOT. */
  http.post(
    `${API}/orders/:id/send-kitchen`,
    handle(({ request, params }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireSeller(ctx);
      requireFeature(ctx, 'KOT');
      const order = findOrder(ctx, String(params.id));
      if (order.status !== 'OPEN' && order.status !== 'HELD') {
        throw conflict('Order is not open', { status: order.status });
      }
      const unsent = order.lines
        .filter((l) => l.quantity > l.sentQuantity)
        .map((line) => ({ line, quantity: line.quantity - line.sentQuantity }));
      if (!unsent.length) throw conflict('Nothing new to send', { reason: 'NOTHING_TO_SEND' });
      const kots = createKots(ctx, order, 'SEND', unsent);
      let updated: OrderRecord = {
        ...order,
        lines: order.lines.map((l) => ({ ...l, sentQuantity: l.quantity })),
      };
      updated = setDeliveryStatus(updated, 'PREPARING', ctx.me.user.displayName);
      save(updated);
      recordAudit(ctx, {
        action: 'pos.order.send',
        entity: 'order',
        entityId: order.id,
        entityLabel: `${order.number}${order.table ? ` · ${order.table.name}` : ''} → kitchen · ${unsent
          .map(({ line, quantity }) => `${line.name} ×${quantity}`)
          .join(', ')}`,
        before: null,
        after: { kots: kots.map((k) => `${k.number} (${k.stationName})`) },
      });
      return HttpResponse.json({ order: publicOrder(updated), kots });
    }),
  ),

  /** REST-007: print the table bill before payment (table shows "bill printed"). */
  http.post(
    `${API}/orders/:id/bill`,
    handle(({ request, params }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireSeller(ctx);
      const order = findOrder(ctx, String(params.id));
      if (order.status !== 'OPEN') throw conflict('Order is not open', { status: order.status });
      const updated: OrderRecord = { ...order, billPrintedAt: nowIso() };
      save(updated);
      recordAudit(ctx, {
        action: 'pos.order.bill',
        entity: 'order',
        entityId: order.id,
        entityLabel: `${order.number}${order.table ? ` · ${order.table.name}` : ''} bill · ${formatMoney(order.totals.total)}`,
        before: null,
        after: { total: order.totals.total },
      });
      return HttpResponse.json(publicOrder(updated));
    }),
  ),

  /** Waiter leaves the table: the order stays open, the terminal is free for another table. */
  http.post(
    `${API}/orders/:id/release`,
    handle(({ request, params }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireSeller(ctx);
      const order = findOrder(ctx, String(params.id));
      const updated: OrderRecord = { ...order, openedByDeviceId: null };
      save(updated);
      return HttpResponse.json(publicOrder(updated));
    }),
  ),

  /** KOT-001/003 active tickets (oldest first) for the kitchen board. */
  http.get(
    `${API}/kots`,
    handle(({ request }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireKitchenView(ctx);
      const p = new URL(request.url).searchParams;
      const status = p.get('status');
      const stationId = p.get('stationId');
      const includeCompleted = p.get('includeCompleted') === 'true';
      const orderId = p.get('orderId');
      return HttpResponse.json(
        tenantKots(ctx)
          .filter(
            (k) =>
              (!status || k.status === status) &&
              (!orderId || k.orderId === orderId) &&
              (!stationId || k.stationId === stationId) &&
              (includeCompleted || k.status !== 'COMPLETED'),
          )
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map(publicKot),
      );
    }),
  ),

  http.get(
    `${API}/kots/:id`,
    handle(({ request, params }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireKitchenView(ctx);
      return HttpResponse.json(publicKot(findKot(ctx, String(params.id))));
    }),
  ),

  // A-408: record a print; the first one is the kitchen's ticket, later ones are COPYs.
  http.post(
    `${API}/kots/:id/print`,
    handle(({ request, params }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireKitchenView(ctx);
      const kot = findKot(ctx, String(params.id));
      const copy = (kot.printCount ?? 0) > 0;
      const updated = {
        ...kot,
        printCount: (kot.printCount ?? 0) + 1,
        printedAt: kot.printedAt ?? nowIso(),
      };
      db.update((d) => {
        d.kots = d.kots.map((k) => (k.id === kot.id ? updated : k));
      });
      recordAudit(ctx, {
        action: copy ? 'kot.reprint' : 'kot.print',
        entity: 'order',
        entityId: kot.orderId,
        entityLabel: `${kot.orderNumber} · ${kot.number} · ${kot.stationName}`,
        before: null,
        after: { copy },
      });
      return HttpResponse.json({ kot: publicKot(updated), copy });
    }),
  ),

  http.post(
    `${API}/kots/:id/start`,
    handle(({ request, params }) =>
      HttpResponse.json(
        moveKot(
          resolveContext(request, { requireLocation: true }),
          String(params.id),
          ['NEW'],
          'PREPARING',
        ),
      ),
    ),
  ),
  http.post(
    `${API}/kots/:id/ready`,
    handle(({ request, params }) =>
      HttpResponse.json(
        moveKot(
          resolveContext(request, { requireLocation: true }),
          String(params.id),
          ['NEW', 'PREPARING'],
          'READY',
        ),
      ),
    ),
  ),
  /**
   * KOT-003: the kitchen corrects what happened to a cancelled item's food (e.g. the till said
   * "not prepared" but it was already cooked). Only the record changes, as on the server: stock
   * was posted when the item was cancelled (A-398).
   */
  http.patch(
    `${API}/kots/:id/items/:itemId/disposition`,
    handle(async ({ request, params }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      requireFeature(ctx, 'KOT');
      requirePermission(ctx, 'kot.manage');
      const { disposition } = await parseBody(request, kotItemDispositionSchema);
      const kot = findKot(ctx, String(params.id));
      const item = kot.items.find((i) => i.id === params.itemId);
      if (!item) throw new MockHttpError('NOT_FOUND', 404, 'Ticket item not found');
      if (kot.kind !== 'CANCEL')
        throw conflict('Only cancelled food has a disposition', { reason: 'NOT_CANCEL_TICKET' });
      const updated = {
        ...kot,
        items: kot.items.map((i) => (i.id === item.id ? { ...i, disposition } : i)),
      };
      db.update((d) => {
        d.kots = d.kots.map((k) => (k.id === kot.id ? updated : k));
      });
      recordAudit(ctx, {
        action: 'kot.item.disposition',
        entity: 'order',
        entityId: kot.orderId,
        entityLabel: `${kot.orderNumber} · ${kot.number} · ${item.quantity} × ${item.name}`,
        before: { disposition: item.disposition ?? null },
        after: { disposition },
      });
      return HttpResponse.json(publicKot(updated));
    }),
  ),

  /** Served / picked up. CANCEL tickets are acknowledged straight from NEW. */
  http.post(
    `${API}/kots/:id/complete`,
    handle(({ request, params }) => {
      const ctx = resolveContext(request, { requireLocation: true });
      const kot = findKot(ctx, String(params.id));
      return HttpResponse.json(
        moveKot(
          ctx,
          kot.id,
          kot.kind === 'CANCEL' ? ['NEW', 'PREPARING', 'READY'] : ['READY'],
          'COMPLETED',
        ),
      );
    }),
  ),
];
