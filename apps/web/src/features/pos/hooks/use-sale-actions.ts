import { isApiError } from '@rbp/api-client';
import type { Kot, Order, OrderLineInput, SendToKitchenResponse } from '@rbp/types';
import { formatMoney, lineKey } from '@rbp/utils';
import { toast } from '@rbp/ui';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { api } from '@/lib/api';
import { useErrorMessage } from '@/components/use-error-message';
import { useSensitiveAction } from '@/features/auth/hooks/use-sensitive-action';
import { useKotPrinter } from '@/features/kitchen/components/use-kot-printer';
import { wasPrinted } from '@/features/kitchen/lib/printed-kots';
import { useLocalizedName } from '@/features/catalog/lib/localized-name';
import {
  useMergeOrders,
  usePrintBill,
  useReleaseOrder,
  useSendToKitchen,
  useTransferTable,
} from '@/features/restaurant/api/queries';
import { useCartStore } from '../store/cart-store';
import { useApprovalPromptStore } from '../store/approval-prompt-store';
import type { DraftTable } from '../store/cart-store';
import { useVoidAdjustment } from '../api/queries';
import { useCancelItem, useCancelOrder, useCreateOrder, useUpdateOrderLines } from '../api/orders';
import type { CartView } from './use-cart';

/**
 * Sale-level actions that reach the server: saving the draft as an order (Hold / before Pay),
 * PIN-guarded reductions on saved lines (REQ-217…232), and cancelling or discarding the sale.
 * Items not yet saved stay free to change (A-202).
 */
export function useSaleActions(cart: CartView) {
  const { t, i18n } = useTranslation('pos');
  const nameOf = useLocalizedName();
  const errorMessage = useErrorMessage();
  const confirmSensitive = useSensitiveAction();
  const createOrder = useCreateOrder();
  const updateLines = useUpdateOrderLines();
  const cancelItem = useCancelItem();
  const cancelOrder = useCancelOrder();
  const voidAdjustment = useVoidAdjustment();
  const sendKitchen = useSendToKitchen();
  const printBill = usePrintBill();
  const release = useReleaseOrder();
  const transfer = useTransferTable();
  const merge = useMergeOrders();
  const askApproval = useApprovalPromptStore((s) => s.ask);
  // CANCEL tickets for food taken off a sent order (rendered by the screen: `kitchenPrintCopy`).
  const kotPrinter = useKotPrinter();

  /**
   * Food taken off a sent order: the server makes a CANCEL ticket per station. Without a kitchen
   * screen the kitchen only knows what is printed, so print it at the till at once, like the SEND
   * ticket at Add to Table (A-407, A-408). The bill is already right if this fails.
   */
  const printCancelTickets = async (orderId: string) => {
    if (kotPrinter.kitchenScreen) return;
    try {
      const kots = (await api.kots.list({ orderId, includeCompleted: true })).filter(
        (k) => k.orderId === orderId && k.kind === 'CANCEL' && !wasPrinted(k),
      );
      kotPrinter.printAtTill(kots);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  /** The save in flight, by payload: an identical second call (double tap) shares it. */
  const pendingSave = useRef<{ key: string; promise: Promise<Order> } | null>(null);

  /** Create or sync the order for this draft. */
  /** `customerId`: attach this customer instead of the cart's (picked in the same step). */
  const saveOrder = async (
    status: 'OPEN' | 'HELD',
    holdLabel?: string,
    customerId?: string | null,
  ): Promise<Order> => {
    const lines = cart.lines
      .filter((l) => l.product || l.openItem)
      .map((l): OrderLineInput =>
        l.openItem
          ? {
              // A-418: an open item keeps the till's line id on the saved order.
              id: l.lineId,
              openItem: {
                name: l.snapshot.name,
                unitPrice: l.snapshot.price.amount,
                taxMode: l.openItem.taxMode,
                serviceCharge: l.openItem.serviceCharge,
                ...(l.openItem.stationId ? { stationId: l.openItem.stationId } : {}),
              },
              quantity: l.quantity,
              ...(l.note ? { note: l.note } : {}),
            }
          : {
              productId: l.productId,
              quantity: l.quantity,
              ...(l.note ? { note: l.note } : {}),
              ...(l.parcel ? { serviceType: 'TAKEAWAY' as const } : {}),
            },
      );
    const body = {
      lines,
      customerId: customerId !== undefined ? customerId : (cart.customer?.id ?? null),
      adjustmentIds: cart.adjustments.map((a) => a.id),
      status,
      ...(holdLabel ? { holdLabel } : {}),
      ...(cart.delivery ? { delivery: cart.delivery } : {}),
    };
    // Two taps in one frame (touch ghost click, Enter + click) reach here before the button
    // disables: the second identical save must not create a second order (perf audit #5).
    const key = JSON.stringify([body, cart.orderType, cart.table?.id ?? null, cart.key]);
    if (pendingSave.current?.key === key) return pendingSave.current.promise;

    const run = async () => {
      // The order this draft is saved as, read fresh from the store: steps that save twice in a
      // row (send to kitchen, then leave the table) must update the order the first step created,
      // not create a second one on the same table ("Table T1 is occupied").
      const saved =
        (cart.key ? useCartStore.getState().carts[cart.key]?.order : null) ?? cart.order;
      const create = () =>
        createOrder.mutateAsync({
          ...body,
          ...(cart.orderType !== 'RETAIL' ? { type: cart.orderType } : {}),
          ...(cart.table ? { tableId: cart.table.id } : {}),
        });
      // Type and table are fixed once saved; the table moves only by transfer.
      const order = saved
        ? await updateLines.mutateAsync({ id: saved.id, body }).catch((e: unknown) => {
            // The saved order is gone from the server: keep the items and save them afresh.
            if (!isApiError(e) || e.status !== 404) throw e;
            toast.warning(t('orderGone', { number: saved.number }));
            return create();
          })
        : await create();
      cart.linkOrder(order);
      return order;
    };
    const promise = run().finally(() => {
      if (pendingSave.current?.promise === promise) pendingSave.current = null;
    });
    pendingSave.current = { key, promise };
    return promise;
  };

  /**
   * Take `quantity` units off a saved line with manager PIN + reason. Resolves false if the
   * employee cancels or the server refuses.
   */
  const cancelSaved = async (lineId: string, targetQuantity: number): Promise<boolean> => {
    const line = cart.lines.find((l) => l.lineId === lineId);
    const saved =
      line && cart.order?.saved[lineKey(line.productId, line.parcel ? 'TAKEAWAY' : undefined)];
    if (!line || !saved || !cart.order) return true;
    const cancelQty = saved.quantity - Math.max(targetQuantity, 0);
    if (cancelQty <= 0) return true;
    const removing = targetQuantity <= 0;
    // A-407: with parcels on the bill, say which part the item is in ("Veg Kottu · Parcel").
    const name = cart.parcels
      ? t('parcel.namePart', {
          name: nameOf(line.product ?? line.snapshot),
          part: line.parcel ? t('parcel.badge') : t('parcel.table'),
        })
      : nameOf(line.product ?? line.snapshot);
    // Unsent units go first; anything beyond them is food the kitchen already has
    // (only items with a kitchen station ever reach it).
    const sentCancelled = line.routed
      ? Math.max(0, cancelQty - (saved.quantity - (saved.sent ?? 0)))
      : 0;
    // One screen: the food (if the kitchen has it), why, then the PIN (A-366).
    const approved = await askApproval({
      action: removing ? 'pos.item.remove' : 'pos.item.quantity.decrease',
      title: t(removing ? 'approval.removeTitle' : 'approval.reduceTitle', { name }),
      summary: cart.order.number,
      change: { before: `×${saved.quantity}`, after: `×${Math.max(targetQuantity, 0)}` },
      ...(sentCancelled > 0
        ? { kitchen: { name, quantity: sentCancelled, scope: 'item' as const } }
        : {}),
    });
    if (!approved) return false;
    // The food: what happens to it, and who ate it when staff did.
    const { verification, ...food } = approved;
    try {
      const order = await cancelItem.mutateAsync({
        id: cart.order.id,
        lineId: saved.lineId,
        body: { quantity: cancelQty, verification, ...food },
      });
      cart.linkOrder(order);
      if (sentCancelled > 0) void printCancelTickets(order.id);
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    }
  };

  const setQuantity = async (lineId: string, quantity: number) => {
    const line = cart.lines.find((l) => l.lineId === lineId);
    // INV: can't go above what's in stock.
    if (line && quantity > line.quantity && quantity > line.available) {
      const name = nameOf(line.product ?? line.snapshot);
      toast.warning(t('stock.only', { count: line.available, name }));
      if (line.quantity >= line.available) return;
      quantity = line.available;
    }
    if (await cancelSaved(lineId, quantity)) cart.setQuantity(lineId, quantity);
  };

  /** True once the item is really gone (kitchen question, PIN and reason all done). */
  const remove = async (lineId: string): Promise<boolean> => {
    if (!(await cancelSaved(lineId, 0))) return false;
    const line = cart.lines.find((l) => l.lineId === lineId);
    const last = cart.lines.length === 1;
    cart.remove(lineId);
    // An unsaved draft: the item's own discounts go with it, and once the bill is empty its
    // bill discounts and charges too (an empty bill can't open Charges/Discount to remove
    // them). They're voided as "sale cleared". A saved order's are handled by the server.
    if (cart.order) return true;
    const gone = cart.adjustments.filter(
      (a) => last || (a.scope === 'LINE' && a.productId === line?.productId),
    );
    for (const a of gone) cart.removeAdjustment(a.id);
    await Promise.allSettled(
      gone.map((a) => voidAdjustment.mutateAsync({ id: a.id, body: { system: 'SALE_CLEARED' } })),
    );
    return true;
  };

  /** Void draft-only adjustments (audited "Sale cleared"); attached ones go with the order. */
  const voidDraftAdjustments = async () => {
    await Promise.allSettled(
      cart.adjustments.map((a) =>
        voidAdjustment.mutateAsync({ id: a.id, body: { system: 'SALE_CLEARED' } }),
      ),
    );
  };

  /** Clear an unsaved draft, or cancel a saved order (PIN + reason). */
  const cancelSale = async (): Promise<boolean> => {
    if (!cart.order) {
      await voidDraftAdjustments();
      cart.clear();
      return true;
    }
    const number = cart.order.number;
    // A-230: food the kitchen already has needs a disposition first, as for a single item.
    const inKitchen = cart.lines.reduce((s, l) => s + (l.routed ? l.sent : 0), 0);
    const approved = await askApproval({
      action: 'pos.order.cancel',
      title: t('approval.cancelTitle', { number }),
      ...(inKitchen > 0
        ? { kitchen: { name: number, quantity: inKitchen, scope: 'order' as const } }
        : {}),
    });
    if (!approved) return false;
    // The food: what happens to it, and who ate it when staff did.
    const { verification, ...food } = approved;
    try {
      const orderId = cart.order.id;
      await cancelOrder.mutateAsync({
        id: orderId,
        body: { verification, ...food },
      });
      // Printed before returning: the caller then leaves the sale screen, and a ticket printed
      // after that would find no page to print on.
      if (inKitchen > 0) await printCancelTickets(orderId);
      // Adjustments added after resume weren't attached yet.
      await voidDraftAdjustments();
      cart.clear();
      toast.success(t('cancelSale.done', { number }));
      return true;
    } catch (e) {
      // Already closed elsewhere (cancelled, voided or paid): the server refuses with a conflict.
      // Drop the stale bill from this till instead of leaving it stuck here.
      if (isApiError(e) && e.code === 'CONFLICT') {
        const current = await api.orders.get(cart.order.id).catch(() => null);
        if (current && current.status !== 'OPEN' && current.status !== 'HELD') {
          cart.clear();
          toast.info(t('staleOrder', { number }));
          return true;
        }
      }
      toast.error(errorMessage(e));
      return false;
    }
  };

  /**
   * A saved order whose items were all removed (A-384): each removal had its own PIN + reason,
   * so the order is cancelled without another one and frees its table.
   */
  const cancelEmptyOrder = async (): Promise<boolean> => {
    if (!cart.order) return true;
    const number = cart.order.number;
    try {
      await cancelOrder.mutateAsync({ id: cart.order.id, body: {} });
      await voidDraftAdjustments();
      cart.clear();
      toast.success(t('emptyOrder.cancelled', { number }));
      return true;
    } catch (e) {
      // A server without A-384 still wants the approval: the usual PIN + reason then.
      if (isApiError(e) && e.code === 'VALIDATION_FAILED') return cancelSale();
      if (isApiError(e) && e.code === 'CONFLICT') {
        const current = await api.orders.get(cart.order.id).catch(() => null);
        if (current && current.status !== 'OPEN' && current.status !== 'HELD') {
          cart.clear();
          toast.info(t('staleOrder', { number }));
          return true;
        }
      }
      toast.error(errorMessage(e));
      return false;
    }
  };

  /** A-404: food already cooked (the prepared queue) went to this sale instead of the kitchen. */
  const announcePrepared = (taken: SendToKitchenResponse['fromPrepared']) => {
    if (!taken?.length) return;
    toast.info(
      t('kitchen.fromPrepared', {
        items: taken.map((x) => `${x.quantity} × ${x.productName}`).join(', '),
      }),
    );
  };

  /**
   * Save the order and send what's new to the kitchen: one KOT per station (REQ-379…395).
   * Resolves the new tickets, or null when it failed (already reported).
   */
  const sendToKitchen = async (): Promise<Kot[] | null> => {
    try {
      const order = await saveOrder('OPEN');
      const { order: sent, kots, fromPrepared } = await sendKitchen.mutateAsync(order.id);
      cart.linkOrder(sent);
      const items = cart.unsent;
      toast.success(
        kots.length
          ? t('kitchen.sent', {
              count: items,
              tickets: kots.map((k) => `${k.number} · ${k.stationName}`).join(', '),
            })
          : t('kitchen.sentNoTicket', { count: items }),
      );
      announcePrepared(fromPrepared);
      return kots;
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    }
  };

  /**
   * Phone order (takeaway / delivery, A-330): hold the sale under `label`, then send its new items
   * to the kitchen, so the food is cooking before the customer comes and picks how to pay.
   * Resolves the held order and its new tickets, or null when it failed (already reported; the
   * sale stays on the till to try again).
   */
  const phoneOrder = async (
    label: string,
    customerId?: string | null,
  ): Promise<{ order: Order; kots: Kot[] } | null> => {
    try {
      const held = await saveOrder('HELD', label || undefined, customerId);
      const { order, kots, fromPrepared } = await sendKitchen.mutateAsync(held.id);
      announcePrepared(fromPrepared);
      return { order, kots };
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    }
  };

  /** REST-007 table bill before payment; resolves the order to preview. */
  const bill = async (): Promise<Order | null> => {
    try {
      const order = await saveOrder('OPEN');
      const billed = await printBill.mutateAsync(order.id);
      toast.success(
        t('kitchen.billPrinted', {
          table: billed.table?.name ?? billed.number,
          amount: formatMoney(billed.totals.total, localeFor(i18n.language)),
        }),
      );
      return billed;
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    }
  };

  /** The waiter moves on: the order stays open on the table, this terminal is free. */
  /**
   * Put the order back on its table and free the till. `justSaved`: the caller saved it a moment
   * ago (e.g. send to kitchen), so skip the second save. The till clears as soon as the order is
   * safe on the server; releasing the table finishes in the background.
   */
  const leaveTable = async ({
    justSaved = false,
  }: { justSaved?: boolean } = {}): Promise<boolean> => {
    let order: { id: string; number: string };
    try {
      const latest = cart.key ? useCartStore.getState().carts[cart.key]?.order : null;
      order = justSaved && latest ? latest : await saveOrder('OPEN');
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    }
    cart.clear();
    toast.success(t('tables.left', { table: cart.table?.name ?? order.number }));
    release.mutateAsync(order.id).catch((e: unknown) => toast.error(errorMessage(e)));
    return true;
  };

  /** REST-004: move the saved bill to another table (PIN + reason). */
  const transferTable = async (to: DraftTable): Promise<boolean> => {
    if (!cart.order || !cart.table) {
      cart.setTable(to);
      return true;
    }
    const from = cart.table;
    const verification = await confirmSensitive('restaurant.table.transfer', {
      reasonTitle: t('tables.transferTitle', { from: from.name, to: to.name }),
      reasonDescription: t('tables.transferDescription'),
      summary: `${cart.order.number} · ${from.name} → ${to.name}`,
      change: { before: from.name, after: to.name },
    });
    if (!verification) return false;
    try {
      await saveOrder('OPEN');
      await transfer.mutateAsync({
        tableId: from.id,
        body: { toTableId: to.id, orderId: cart.order.id, verification },
      });
      cart.setTable(to);
      toast.success(t('tables.transferred', { from: from.name, to: to.name }));
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    }
  };

  /**
   * A-419: another table's bill joins this one (PIN + reason); its table is freed. Bills with a
   * payment can't be merged (the server says which).
   */
  const mergeTable = async (source: {
    orderId: string;
    number: string;
    tableName: string;
  }): Promise<boolean> => {
    if (!cart.order || !cart.table) return false;
    const into = cart.table;
    const order = cart.order;
    const verification = await confirmSensitive('restaurant.table.merge', {
      reasonTitle: t('tables.mergeTitle', { from: source.tableName, to: into.name }),
      reasonDescription: t('tables.mergeDescription'),
      summary: `${source.number} · ${source.tableName} → ${order.number} · ${into.name}`,
    });
    if (!verification) return false;
    try {
      await saveOrder('OPEN');
      const res = await merge.mutateAsync({
        id: order.id,
        body: { sourceOrderIds: [source.orderId], verification },
      });
      cart.loadOrder(res.order);
      toast.success(t('tables.merged', { from: source.tableName, to: into.name }));
      if (res.voidedAdjustments?.length)
        toast.info(
          t('tables.mergeRemoved', {
            labels: res.voidedAdjustments.map((a) => a.label).join(', '),
          }),
        );
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    }
  };

  /** A-419: save the bill as it stands, so a split works on what the server has. */
  const prepareSplit = async (): Promise<Order | null> => {
    try {
      return await saveOrder('OPEN');
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    }
  };

  return {
    saveOrder,
    sendToKitchen,
    phoneOrder,
    bill,
    leaveTable,
    transferTable,
    mergeTable,
    prepareSplit,
    setQuantity,
    remove,
    cancelSale,
    cancelEmptyOrder,
    saving: createOrder.isPending || updateLines.isPending,
    /** Render once on the screen: the paper copy of a CANCEL ticket while it prints. */
    kitchenPrintCopy: kotPrinter.printCopy,
    restaurantBusy:
      sendKitchen.isPending || printBill.isPending || release.isPending || transfer.isPending,
  };
}
