import type {
  CancelItemRequest,
  CancelOrderRequest,
  CreatePromotionRequest,
  DrawerEvent,
  DrawerEventListParams,
  KotItemDispositionRequest,
  CreateAdjustmentRequest,
  CreateOrderRequest,
  CreateReturnRequest,
  DeliveryAssignRequest,
  DeliveryListParams,
  DeliveryStatusRequest,
  DrawerEventRequest,
  Kot,
  KotListParams,
  KotPrintResponse,
  MergeOrdersRequest,
  MergeOrdersResponse,
  Order,
  OrderApprovalRequest,
  OrderLineInput,
  OrderListParams,
  PayOrderRequest,
  PaymentMethodSetting,
  PosSettings,
  Promotion,
  RestaurantTable,
  SaveTableRequest,
  SendToKitchenResponse,
  SplitOrderRequest,
  SplitOrderResponse,
  TransferTableRequest,
  UpdateOrderLinesRequest,
  VoidAdjustmentRequest,
} from '@rbp/types';
import { ApiError } from '../errors';
import type { RbpApi } from '../endpoints';
import type { RealContext } from './context';
import {
  asPage,
  compact,
  enc,
  fetchAllPages,
  flatVerification,
  iso,
  itemsOf,
  p,
  pick,
  unsupported,
  type Client,
  type Row,
} from './http';
import {
  amountDue,
  toAdjustment,
  toChargeType,
  toOrder,
  toOrderReturn,
  toParcelPacking,
  toReceipt,
  toReturnReceipt,
} from './mappers/order';

export function realOrders(client: Client, ctx: RealContext) {
  const getRow = (id: string, signal?: AbortSignal) =>
    client.get<Row>(p(`/orders/${enc(id)}`), { signal });
  const get = async (id: string, signal?: AbortSignal) => toOrder(await getRow(id, signal));

  /** Most order writes answer with a partial row: read the whole order back. */
  const thenGet = (id: string) => async (): Promise<Order> => get(id);

  const locationId = () => ctx.me?.currentLocation?.id ?? unsupported('A location');

  /**
   * A-418 (OFFLINE-05): an open item goes as `{ id, openItem }` (name and price typed at the till,
   * no product); the server keeps the till's line id. It needs permission `pos.open_item` (403)
   * and the location's `openItemEnabled` (409 OPEN_ITEM_DISABLED).
   */
  const openItemBody = (
    l: OrderLineInput & { openItem: NonNullable<OrderLineInput['openItem']> },
  ) =>
    compact({
      id: l.id,
      openItem: compact({
        name: l.openItem.name,
        unitPrice: l.openItem.unitPrice,
        taxMode: l.openItem.taxMode,
        serviceCharge: l.openItem.serviceCharge,
        stationId: l.openItem.stationId,
      }),
      quantity: l.quantity,
      note: l.note,
    });
  const isOpenItem = (
    l: OrderLineInput,
  ): l is OrderLineInput & { openItem: NonNullable<OrderLineInput['openItem']> } => !!l.openItem;

  /** Catalogue lines (the till's own line id is only kept for open items). */
  const productLines = (lines: OrderLineInput[]) =>
    lines
      .filter((l) => !isOpenItem(l))
      // The id stays: an offline till sets it on a create (OFFLINE-01); nothing else does.
      .map(({ productId, openItem: _o, ...rest }) => ({
        ...rest,
        productId: productId ?? unsupported('A line without a product'),
      }));

  /**
   * The location's POS settings for receipts. They change only in Settings, so one read is kept for
   * a few minutes instead of one per receipt (FRONTEND_TICKET_PERF_02).
   */
  const SETTINGS_MS = 5 * 60_000;
  let settingsCache: { location: string; at: number; value: Promise<PosSettings | null> } | null =
    null;
  const posSettings = (signal?: AbortSignal) => {
    const location = locationId();
    if (
      settingsCache &&
      settingsCache.location === location &&
      Date.now() - settingsCache.at < SETTINGS_MS
    )
      return settingsCache.value;
    const value = client
      .get<PosSettings>(p(`/pos-config/settings/${enc(location)}`), { signal })
      .catch(() => {
        settingsCache = null; // a failed read is not kept
        return null;
      });
    settingsCache = { location, at: Date.now(), value };
    return value;
  };

  /**
   * The order as read right after a payment, for the receipt that opens next: the receipt is built
   * from it instead of reading the order again (FRONTEND_TICKET_PERF_02). Used once, for a few
   * seconds; a reprint later reads the order afresh.
   */
  const RECEIPT_MS = 15_000;
  const justPaid = new Map<string, { row: Row; at: number }>();

  /**
   * A-420: the return just made, by return id. `GET /orders/:id` lists returns (OFFLINE-07); this
   * copy only covers the read right after the return, should the order read lack it.
   */
  const RETURN_MS = 5 * 60_000;
  const justReturned = new Map<string, { row: Row; at: number }>();

  /**
   * Payments whose answer never arrived (dropped connection, timeout), by order + what was pressed.
   * The client keeps the Idempotency-Key of such a request, so pressing the same thing again sends
   * the same body with the same key and the server replays the saved payment (A-412).
   */
  const unanswered = new Set<string>();
  const lostTryOn = (id: string) => [...unanswered].some((k) => k.startsWith(`${id}|`));
  const forgetTries = (id: string) => {
    for (const k of [...unanswered]) if (k.startsWith(`${id}|`)) unanswered.delete(k);
  };

  /** 409 `ALREADY_PAID`: the bill was paid elsewhere; nothing was taken here. */
  const alreadyPaid = (order: Order) => {
    const last = order.payments.filter((x) => x.kind === 'SALE').at(-1);
    return new ApiError('CONFLICT', 'This bill is already paid.', 409, {
      details: {
        reason: 'ALREADY_PAID',
        amountPaid: (order.totals.amountPaid ?? order.totals.total).amount,
        method: last?.method,
        paidAt: order.paidAt ?? last?.createdAt,
      },
    });
  };

  /**
   * One request per payment (FRONTEND_TICKET_PERF_08, backend PERF-01): no amount is sent, the
   * server takes what is due under its order lock (cash: at most what was handed over, less is a
   * part payment), and its answer carries the paid order, which the receipt then uses. A-234: a fully
   * paid Takeaway / Delivery order goes to the kitchen in this same request.
   *
   * A-417 split payment: a card / transfer / credit tender for part of the bill sends its `amount`
   * (PaymentDto.amount); the order stays OPEN until the payments reach the total. The till takes
   * one tender at a time, so each is its own request; the server's all-or-nothing
   * `POST /orders/{id}/payments/batch` (OFFLINE-03) is for several tenders at once and isn't
   * needed here (checked live 2026-12-09: card part, then cash rest with change).
   */
  const pay = async (id: string, body: PayOrderRequest): Promise<Order> => {
    const tendered = body.tendered?.amount;
    const amount = body.amount?.amount;
    const attempt = `${id}|${body.method}|${amount ?? ''}|${tendered ?? ''}|${body.reference ?? ''}`;
    unanswered.add(attempt);
    let answer: Row;
    try {
      answer = await client.post<Row>(
        p(`/orders/${enc(id)}/payments`),
        compact({
          id: body.id,
          method: body.method,
          amount,
          tenderedAmount: body.method === 'CASH' ? tendered : undefined,
          reference: body.reference || undefined,
        }),
      );
    } catch (error) {
      // The server answered (a refusal): it saved nothing, so the next press starts afresh.
      if (error instanceof ApiError && error.status > 0 && error.status < 500) {
        unanswered.delete(attempt);
        // Not payable any more. When it is PAID: a lost try of this till's (then retried with
        // another amount) went through, or another till took it (FRONTEND_TICKET_PAID_ELSEWHERE).
        if (error.status === 409 && error.details?.reason === 'INVALID_STATUS') {
          const order = await get(id);
          if (order.status === 'PAID') {
            if (lostTryOn(id)) {
              forgetTries(id);
              return order;
            }
            throw alreadyPaid(order);
          }
        }
      }
      throw error;
    }
    forgetTries(id);
    // An older server answers without the order: read it once.
    const row =
      answer?.order && Array.isArray(answer.order.lines) ? answer.order : await getRow(id);
    justPaid.set(id, { row, at: Date.now() });
    return toOrder(row);
  };

  const orders: RbpApi['orders'] = {
    list: async (params: OrderListParams = {}, signal?: AbortSignal) => {
      const query = pick(params, ['status', 'type', 'from', 'to']);
      const load = (page: number, pageSize: number) =>
        client.get<{ items: Row[]; total: number; page: number; pageSize: number }>(p('/orders'), {
          query: { ...query, page, pageSize },
          signal,
        });
      // BE-GAP B18: search is ignored server-side; filter the newest 500 here.
      if (params.search) {
        const needle = params.search.toLowerCase();
        const rows = await fetchAllPages(load, 5);
        const matches = rows
          .map(toOrder)
          .filter((o) =>
            `${o.number} ${o.customer?.name ?? ''} ${o.customer?.phone ?? ''}`
              .toLowerCase()
              .includes(needle),
          );
        return asPage(matches, params.page ?? 1, params.pageSize ?? 20);
      }
      const res = await load(params.page ?? 1, params.pageSize ?? 20);
      return { ...res, items: res.items.map(toOrder) };
    },
    get,
    create: async (body: CreateOrderRequest) => {
      const created = await client.post<Row>(
        p('/orders'),
        compact({
          // OFFLINE-01: only an offline till sets these (offline/wrap.ts).
          id: body.id,
          type: body.type ?? 'RETAIL',
          tableId: body.tableId ?? undefined,
          customerId: body.customerId ?? undefined,
          holdLabel: body.holdLabel,
          delivery: body.delivery
            ? compact({
                address: body.delivery.address,
                phone: body.delivery.phone,
                note: body.delivery.instructions || undefined,
              })
            : undefined,
          lines: [
            ...productLines(body.lines).map((l) =>
              compact({
                id: l.id,
                productId: l.productId,
                quantity: l.quantity,
                note: l.note,
                // A-407: only sent for a parcel line; the server takes it on DINE_IN orders only (other
                // types: 400 fieldErrors.lines), and the POS offers parcels on a table bill only.
                serviceType: l.serviceType === 'TAKEAWAY' ? l.serviceType : undefined,
              }),
            ),
            ...body.lines.filter(isOpenItem).map(openItemBody),
          ],
          // Approved discounts, charges and price changes (POST /pos-config/adjustments).
          adjustmentIds: body.adjustmentIds?.length ? body.adjustmentIds : undefined,
        }),
      );
      if (body.status === 'HELD') {
        const held = await client.post<Row>(
          p(`/orders/${enc(created.id)}/hold`),
          compact({ label: body.holdLabel }),
        );
        // The hold answer is the whole order (backend 2c0b5e5); an older one had no lines.
        return Array.isArray(held?.lines) ? toOrder(held) : get(created.id);
      }
      // The create answer is the whole order, read after its totals (checked 2026-12-06). Using it
      // instead of reading the order back means no second request whose loss would make the till
      // forget an order the server already has (FRONTEND_TICKET_PERF_07). An answer without lines
      // (an older server) is still read back.
      return Array.isArray(created.lines) ? toOrder(created) : get(created.id);
    },
    updateLines: async (id: string, body: UpdateOrderLinesRequest) => {
      const order = await get(id);
      if (
        body.customerId !== undefined &&
        (body.customerId ?? null) !== (order.customer?.id ?? null)
      ) {
        unsupported('Changing the customer on a saved order');
      }
      // The cart holds one line per product, or two when a dine-in table takes some of it away
      // (A-407: product + service type). Products already on the order change that line's
      // quantity/note; new products go as { productId } lines (BE-GAP B2, fixed 2026-11-24),
      // which the server prices for the order's type (or the line's own takeaway type) and
      // leaves unsent so the next send-to-kitchen puts only them on a KOT. One PUT, applied
      // atomically.
      type Change =
        | { lineId: string; quantity: number; note?: string }
        | { productId: string; quantity: number; note?: string; serviceType?: 'TAKEAWAY' }
        | ReturnType<typeof openItemBody>;
      const changes: Change[] = [];
      const keyOf = (l: { productId: string | null; serviceType?: string | undefined }) =>
        l.serviceType === 'TAKEAWAY' ? `${l.productId}~TAKEAWAY` : (l.productId ?? '');
      const wanted = new Map<
        string,
        { productId: string; parcel: boolean; quantity: number; note?: string }
      >();
      for (const l of productLines(body.lines)) {
        const key = keyOf(l);
        const prev = wanted.get(key);
        wanted.set(key, {
          productId: l.productId,
          parcel: l.serviceType === 'TAKEAWAY',
          quantity: (prev?.quantity ?? 0) + l.quantity,
          ...((l.note ?? prev?.note) ? { note: l.note ?? prev?.note } : {}),
        });
      }
      for (const [key, want] of wanted) {
        // Another client may have added the same product as a second line: the first takes
        // the note, and a quantity change lands on the last lines.
        const lines = order.lines.filter((l) => keyOf(l) === key);
        if (!lines.length) {
          if (want.quantity > 0) {
            changes.push(
              compact({
                productId: want.productId,
                quantity: want.quantity,
                note: want.note,
                serviceType: want.parcel ? ('TAKEAWAY' as const) : undefined,
              }),
            );
          }
          continue;
        }
        let delta = want.quantity - lines.reduce((sum, l) => sum + l.quantity, 0);
        lines.forEach((line, i) => {
          const isLast = i === lines.length - 1;
          let quantity = line.quantity;
          if (delta > 0 && isLast) {
            quantity += delta;
            delta = 0;
          } else if (delta < 0) {
            // Reduce from the last line back, never below zero.
            const fromLater = lines.slice(i + 1).reduce((sum, l) => sum + l.quantity, 0);
            const cut = Math.max(0, -delta - fromLater);
            quantity = Math.max(0, line.quantity - cut);
          }
          const note = i === 0 ? want.note : line.note;
          if (quantity !== line.quantity || (note ?? '') !== (line.note ?? '')) {
            changes.push(compact({ lineId: line.id, quantity, note }));
          }
        });
      }
      // A-418: open items by the till's line id, which the saved line keeps. One already on the
      // order changes its quantity / note; a new one is added with its name and price.
      const openItems = body.lines.filter(isOpenItem);
      for (const l of openItems) {
        const line = l.id ? order.lines.find((x) => x.id === l.id) : undefined;
        if (!line) {
          if (l.quantity > 0) changes.push(openItemBody(l));
        } else if (l.quantity !== line.quantity || (l.note ?? '') !== (line.note ?? '')) {
          changes.push(compact({ lineId: line.id, quantity: l.quantity, note: l.note }));
        }
      }
      for (const line of order.lines) {
        const kept =
          line.productId === null
            ? openItems.some((l) => l.id === line.id)
            : wanted.has(keyOf(line));
        if (!kept) changes.push({ lineId: line.id, quantity: 0 });
      }
      // Ids already on the order may be sent again; ones left out stay attached (removing one
      // is a void). A new discount alone is saved with an empty line list.
      const newAdjustments = (body.adjustmentIds ?? []).filter(
        (a) => !order.adjustments.some((x) => x.id === a),
      );
      let saved = order;
      if (changes.length || newAdjustments.length) {
        const answer = await client.put<Row>(
          p(`/orders/${enc(id)}/lines`),
          compact({
            lines: changes,
            adjustmentIds: newAdjustments.length ? newAdjustments : undefined,
          }),
        );
        // The answer is the whole order except its delivery details, which a line change keeps.
        saved = Array.isArray(answer?.lines)
          ? { ...toOrder(answer), delivery: order.delivery }
          : await get(id);
      }
      if (body.status === 'HELD' && order.status === 'OPEN') {
        const held = await client.post<Row>(
          p(`/orders/${enc(id)}/hold`),
          compact({ label: body.holdLabel }),
        );
        return Array.isArray(held?.lines) ? toOrder(held) : get(id);
      }
      return saved;
    },
    // The backend resumes HELD orders only (409 otherwise); an OPEN order, e.g. a table's
    // running bill, is already editable, so it's simply read.
    resume: async (id: string) => {
      const order = await get(id);
      if (order.status === 'OPEN') return order;
      const resumed = await client.post<Row>(p(`/orders/${enc(id)}/resume`));
      // The resume answer is the whole order (backend 2c0b5e5); an older one had no lines.
      return Array.isArray(resumed?.lines) ? toOrder(resumed) : get(id);
    },
    pay,
    // What happens to food the kitchen already has goes too (A-398); without it the server
    // records the removed units as NOT_PREPARED.
    cancelItem: (id: string, lineId: string, body: CancelItemRequest) =>
      client
        .post(
          p(`/orders/${enc(id)}/cancel-item`),
          compact({
            lineId,
            quantity: body.quantity,
            ...flatVerification(body.verification),
            disposition: body.disposition,
            staffMealEmployeeId: body.staffMealEmployeeId,
          }),
        )
        .then(thenGet(id)),
    cancel: (id: string, body: CancelOrderRequest) =>
      client
        // What happens to food the kitchen already has goes too (A-374); without it the server
        // records everything as NOT_PREPARED.
        .post(
          p(`/orders/${enc(id)}/cancel`),
          compact({
            // None for an empty order (A-384): the server records "All items removed".
            ...(body.verification ? flatVerification(body.verification) : {}),
            disposition: body.disposition,
            staffMealEmployeeId: body.staffMealEmployeeId,
          }),
        )
        .then(thenGet(id)),
    void: (id: string, body: OrderApprovalRequest) =>
      client
        .post(p(`/orders/${enc(id)}/void`), flatVerification(body.verification))
        .then(thenGet(id)),
    createReturn: async (id: string, body: CreateReturnRequest) => {
      // BE-GAP B16: no ORIGINAL; refund the way the sale was paid.
      let refundMethod: string = body.refundMethod;
      if (refundMethod === 'ORIGINAL') {
        const order = await get(id);
        refundMethod =
          order.payments.find((x) => x.kind === 'SALE' && x.status === 'CAPTURED')?.method ??
          'CASH';
      }
      const created = await client.post<Row>(p(`/orders/${enc(id)}/returns`), {
        lines: body.lines,
        refundMethod,
        restock: body.restock ?? true,
        ...flatVerification(body.verification),
      });
      justReturned.set(created.id, { row: created, at: Date.now() });
      // Older servers' order read doesn't include returns; the caller needs the one just made.
      const order = await get(id);
      return order.returns.some((r) => r.id === created.id)
        ? order
        : { ...order, returns: [...order.returns, toOrderReturn(created, ctx.currency)] };
    },
    receipt: async (id: string, signal?: AbortSignal) => {
      const paid = justPaid.get(id);
      justPaid.delete(id);
      const fresh = paid && Date.now() - paid.at < RECEIPT_MS ? paid.row : undefined;
      const [row, settings] = await Promise.all([fresh ?? getRow(id, signal), posSettings(signal)]);
      const device = ctx.me?.device;
      return toReceipt(
        toOrder(row),
        row.receiptPrints ?? 0,
        ctx.me,
        settings,
        device && device.id === row.deviceId ? device.name : null,
      );
    },
    /**
     * A-420: built here from the order and its `returns` (OFFLINE-07), like the sale receipt; the
     * print count is the return's own `receiptPrints`.
     */
    returnReceipt: async (id: string, returnId: string, signal?: AbortSignal) => {
      const [row, settings] = await Promise.all([getRow(id, signal), posSettings(signal)]);
      const listed = Array.isArray(row.returns)
        ? (row.returns as Row[]).find((r) => r.id === returnId)
        : undefined;
      const kept = justReturned.get(returnId);
      const retRow = listed ?? (kept && Date.now() - kept.at < RETURN_MS ? kept.row : undefined);
      if (!retRow) return unsupported('Return receipts', 'RETURN_RECEIPT');
      const device = ctx.me?.device;
      return toReturnReceipt(
        toOrder(row),
        toOrderReturn(retRow, ctx.currency),
        retRow.receiptPrints ?? 0,
        ctx.me,
        settings,
        device && device.id === row.deviceId ? device.name : null,
      );
    },
    sendToKitchen: async (id: string) => {
      const res = await client.post<{
        order: Row;
        kots: Kot[];
        fromPrepared?: SendToKitchenResponse['fromPrepared'];
      }>(p(`/orders/${enc(id)}/send-to-kitchen`));
      return {
        order: toOrder(res.order),
        kots: res.kots,
        // A-404: units taken from the prepared queue instead of the kitchen.
        ...(res.fromPrepared?.length ? { fromPrepared: res.fromPrepared } : {}),
      } satisfies SendToKitchenResponse;
    },
    bill: (id: string) => client.post(p(`/orders/${enc(id)}/bill`)).then(thenGet(id)),
    release: (id: string) => client.post(p(`/orders/${enc(id)}/release`)).then(thenGet(id)),
    deliveryStatus: async (id: string, body: DeliveryStatusRequest) => {
      // BE-GAP B17: collect-on-delivery is a separate payment first.
      if (body.payment) {
        const order = await get(id);
        if (amountDue(order) > 0) {
          await pay(id, {
            method: body.payment.method,
            ...(body.payment.tendered ? { tendered: body.payment.tendered } : {}),
          });
        }
      }
      await client.patch(p(`/deliveries/${enc(id)}/status`), { status: body.status });
      return get(id);
    },
    deliveryAssign: (id: string, body: DeliveryAssignRequest) =>
      client.post(p(`/deliveries/${enc(id)}/assign`), { riderId: body.riderId }).then(thenGet(id)),
    /**
     * A-419 (OFFLINE-04): manager PIN + reason, flat as on transfer-table (`restaurant.table.merge`;
     * the approver needs `pos.order.merge`, 428 without a verification). Item discounts that would
     * also hit another bill's same product: 409 MERGE_DISCOUNT_CLASH. Bill-level discounts and
     * charges of the sources come back in `voidedAdjustments`.
     */
    merge: async (id: string, body: MergeOrdersRequest): Promise<MergeOrdersResponse> => {
      const res = await client.post<{ order: Row; merged?: Row[]; voidedAdjustments?: Row[] }>(
        p(`/orders/${enc(id)}/merge`),
        compact({
          sourceOrderIds: body.sourceOrderIds,
          expectedVersions: body.expectedVersions,
          ...(body.verification ? flatVerification(body.verification) : {}),
        }),
      );
      return {
        order: toOrder(res.order),
        merged: (res.merged ?? []).map((m) => ({
          id: m.id,
          number: m.number,
          status: 'CANCELLED' as const,
          mergedIntoOrderId: m.mergedIntoOrderId ?? id,
        })),
        ...(res.voidedAdjustments?.length
          ? {
              voidedAdjustments: res.voidedAdjustments.map((a) => ({
                id: a.id,
                label: a.label ?? '',
              })),
            }
          : {}),
      };
    },
    /**
     * A-419 (OFFLINE-04): no PIN (permission `pos.order.split`). 409 SPLIT_HAS_PAYMENTS, 422
     * SPLIT_TAKES_EVERYTHING; the answer is both whole bills.
     */
    split: async (id: string, body: SplitOrderRequest): Promise<SplitOrderResponse> => {
      const res = await client.post<{ source: Row; created: Row }>(
        p(`/orders/${enc(id)}/split`),
        compact({ newOrderId: body.newOrderId, lines: body.lines, tableId: body.tableId }),
      );
      return { source: toOrder(res.source), created: toOrder(res.created) };
    },
    print: async (id: string, returnId?: string) => {
      if (returnId) {
        // A-420: the return's own print count and audit (BACKEND_TICKET_OFFLINE_07).
        const [res, settings] = await Promise.all([
          client.post<{ receiptPrints?: number }>(
            p(`/orders/${enc(id)}/returns/${enc(returnId)}/receipt`),
          ),
          posSettings(),
        ]);
        return {
          printer: settings?.receiptPrinter ?? 'Receipt Printer',
          copy: (res?.receiptPrints ?? 1) > 1 ? ('REPRINT' as const) : ('ORIGINAL' as const),
        };
      }
      const [row, settings] = await Promise.all([getRow(id), posSettings()]);
      const printer = settings?.receiptPrinter ?? 'Receipt Printer';
      if (row.status === 'OPEN' || row.status === 'HELD') {
        await client.post(p(`/orders/${enc(id)}/bill`));
        return { printer, copy: 'BILL' as const };
      }
      await client.post(p(`/orders/${enc(id)}/receipt`));
      return {
        printer,
        copy: (row.receiptPrints ?? 0) > 0 ? ('REPRINT' as const) : ('ORIGINAL' as const),
      };
    },
  };

  const tables: RbpApi['tables'] = {
    list: (signal?: AbortSignal) => client.get<RestaurantTable[]>(p('/tables'), { signal }),
    transfer: async (tableId: string, body: TransferTableRequest) => {
      let orderId = body.orderId;
      if (!orderId) {
        const all = await client.get<RestaurantTable[]>(p('/tables'));
        orderId = all.find((t) => t.id === tableId)?.orders[0]?.id;
        if (!orderId) unsupported('Moving an empty table');
      }
      await client.post(p(`/orders/${enc(orderId)}/transfer-table`), {
        toTableId: body.toTableId,
        ...flatVerification(body.verification),
      });
      return get(orderId);
    },
    // The server answers with the bare table row: read the list back for its live state.
    create: async (body: SaveTableRequest) => {
      const row = await client.post<Row>(p(`/tables/${enc(locationId())}`), {
        name: body.name,
        area: body.area,
        seats: body.seats,
      });
      return tableFromList(row);
    },
    update: async (id: string, body: Partial<SaveTableRequest>) => {
      const row = await client.patch<Row>(
        p(`/tables/${enc(locationId())}/${enc(id)}`),
        compact({ name: body.name, area: body.area, seats: body.seats }),
      );
      return tableFromList(row);
    },
  };

  async function tableFromList(row: Row): Promise<RestaurantTable> {
    const all = await client.get<RestaurantTable[]>(p('/tables'));
    return (
      all.find((t) => t.id === row.id) ?? {
        id: row.id,
        locationId: row.locationId,
        name: row.name,
        area: row.area,
        seats: row.seats,
        status: 'FREE',
        orders: [],
      }
    );
  }

  const kots: RbpApi['kots'] = {
    // One sale's tickets: with orderId the server includes completed ones by itself.
    list: (params: KotListParams = {}, signal?: AbortSignal) =>
      client.get<Kot[]>(p('/kots'), {
        query: pick(params, ['status', 'includeCompleted', 'stationId', 'orderId']),
        signal,
      }),
    get: (id: string, signal?: AbortSignal) => client.get<Kot>(p(`/kots/${enc(id)}`), { signal }),
    start: (id: string) => client.post<Kot>(p(`/kots/${enc(id)}/start`)),
    ready: (id: string) => client.post<Kot>(p(`/kots/${enc(id)}/ready`)),
    complete: (id: string) => client.post<Kot>(p(`/kots/${enc(id)}/complete`)),
    // A-408: the server counts prints and answers { kot, copy } (pos_backend 6ef8408), so a
    // reprint from any till says COPY.
    print: (id: string) => client.post<KotPrintResponse>(p(`/kots/${enc(id)}/print`)),
    // The server answers with the bare ticket item: read the whole ticket back.
    setDisposition: async (id: string, itemId: string, body: KotItemDispositionRequest) => {
      await client.patch(
        p(`/kots/${enc(id)}/items/${enc(itemId)}/disposition`),
        compact({ disposition: body.disposition, staffMealEmployeeId: body.staffMealEmployeeId }),
      );
      return client.get<Kot>(p(`/kots/${enc(id)}`));
    },
  };

  const deliveries: RbpApi['deliveries'] = {
    list: async (params: DeliveryListParams = {}, signal?: AbortSignal) =>
      (
        await client.get<Row[]>(p('/deliveries'), {
          query: pick(params, ['status', 'riderId', 'date']),
          signal,
        })
      ).map(toOrder),
    get: async (id: string, signal?: AbortSignal) =>
      toOrder(await client.get<Row>(p(`/deliveries/${enc(id)}`), { signal })),
    // BE-GAP B8: currently answers 500.
    riders: (signal?: AbortSignal) => client.get(p('/delivery-riders'), { signal }),
  };

  /**
   * The location's charge types. Settings (parcel packing) and the charges list both need them and
   * are read together, so one request answers both (FRONTEND_TICKET_PERF_03). Not tied to either
   * caller's cancel signal, since the other may still want the answer.
   */
  let charges: { location: string; at: number; rows: Promise<Row[]> } | null = null;
  const chargeRows = () => {
    const location = locationId();
    if (charges && charges.location === location && Date.now() - charges.at < 2_000)
      return charges.rows;
    const rows = client.get<Row[]>(p(`/pos-config/charge-types/${enc(location)}`));
    charges = { location, at: Date.now(), rows };
    return rows;
  };

  const pos: RbpApi['pos'] = {
    settings: async (signal?: AbortSignal) => {
      const [settings, charges] = await Promise.all([
        client.get<PosSettings>(p(`/pos-config/settings/${enc(locationId())}`), { signal }),
        chargeRows().catch(() => []),
      ]);
      return { ...settings, parcelPacking: toParcelPacking(charges) };
    },
    // Only the charges this location offers (SET-007); the server refuses the others.
    chargeTypes: async () =>
      (await chargeRows()).filter((c) => c.offered !== false).map(toChargeType),
    promotions: async (signal?: AbortSignal) =>
      (await client.get<Row[]>(p('/pos-config/promotions'), { signal })).map(toPromotion),
    // New promotions go last: the server lists them by `position`, and its default is 0 (first).
    createPromotion: async (body: CreatePromotionRequest) => {
      const rows = await client.get<Row[]>(p('/pos-config/promotions'));
      const position = rows.reduce((max, r) => Math.max(max, Number(r.position ?? 0) + 1), 0);
      return toPromotion(
        await client.post<Row>(p('/pos-config/promotions'), {
          code: body.code,
          name: body.name,
          mode: body.mode,
          value: body.value,
          scope: body.scope,
          position,
        }),
      );
    },
    // The rows carry ids only; names come from the lists the till already reads. A list the
    // user can't read leaves the id's place to a dash rather than failing the page.
    drawerEvents: async (params: DrawerEventListParams = {}, signal?: AbortSignal) => {
      const page = params.page ?? 1;
      const pageSize = Math.min(100, params.pageSize ?? 25);
      const [res, employees, reasons, devices] = await Promise.all([
        client.get<{ items: Row[]; total: number }>(p('/pos-config/drawer-events'), {
          query: { locationId: params.locationId, page, pageSize },
          signal,
        }),
        client
          .get<Row[] | { items: Row[] }>(p('/employees'), { query: { pageSize: 200 }, signal })
          .then(itemsOf)
          .catch(() => [] as Row[]),
        client
          .get<Row[]>(p('/reasons'), { query: { action: 'pos.drawer.open' }, signal })
          .catch(() => [] as Row[]),
        client
          .get<Row[] | { items: Row[] }>(p('/devices'), { signal })
          .then(itemsOf)
          .catch(() => [] as Row[]),
      ]);
      const nameOf = (rows: Row[], id: unknown, field = 'name') =>
        rows.find((r) => r.id === id)?.[field] as string | undefined;
      const locations = ctx.me?.locations ?? [];
      const items = res.items.map((r): DrawerEvent => ({
        id: r.id,
        locationId: r.locationId,
        locationName: locations.find((l) => l.id === r.locationId)?.name ?? r.locationId,
        deviceName: r.deviceId ? (nameOf(devices, r.deviceId) ?? r.deviceId) : null,
        employeeName: nameOf(employees, r.employeeId, 'fullName') ?? '—',
        reasonCode: r.reasonCode,
        reasonLabel:
          (reasons.find((x) => x.code === r.reasonCode)?.label as string | undefined) ??
          r.reasonCode,
        reasonComment: r.reasonComment ?? null,
        openedAt: iso(r.openedAt),
      }));
      return { items, page, pageSize, total: res.total ?? items.length };
    },
    paymentMethods: async (signal?: AbortSignal) =>
      (await client.get<Row[]>(p('/pos-config/payment-methods'), { signal })).map(
        (m): PaymentMethodSetting => ({ method: m.method, enabled: m.enabled }),
      ),
    // BE-GAP B7: a verification is checked against `open_drawer`, which the PIN check rejects.
    // The PIN was already checked by /employee-verifications; the drawer opens as the login's
    // own employee.
    openDrawer: async (body: DrawerEventRequest) => {
      const row = await client.post<Row>(
        p('/pos-config/drawer-events'),
        compact({
          reasonCode: body.verification.reasonCode,
          reasonComment: body.verification.reasonComment,
        }),
      );
      return { id: row.id as string, openedAt: iso(row.openedAt) };
    },
    adjustments: {
      create: async (body: CreateAdjustmentRequest) =>
        toAdjustment(
          await client.post<Row>(
            p('/pos-config/adjustments'),
            compact({
              kind: body.kind,
              scope: body.scope,
              productId: body.productId,
              promotionCode: body.promotionCode,
              chargeCode: body.chargeCode,
              mode: body.mode,
              value: body.value,
              label: body.label,
              ...(body.verification ? flatVerification(body.verification) : {}),
            }),
          ),
        ),
      void: async (id: string, body: VoidAdjustmentRequest = {}) =>
        toAdjustment(
          await client.post<Row>(
            p(`/pos-config/adjustments/${enc(id)}/void`),
            compact({
              system: body.system,
              ...(body.verification ? flatVerification(body.verification) : {}),
            }),
          ),
        ),
    },
  };

  return { orders, tables, kots, deliveries, pos };
}

function toPromotion(r: Row): Promotion {
  return { code: r.code, name: r.name, mode: r.mode, value: r.value, scope: r.scope };
}
