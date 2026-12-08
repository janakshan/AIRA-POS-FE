import type { Kot, LocationProduct, Order, RestaurantTable } from '@rbp/types';
import { toast } from '@rbp/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useErrorMessage } from '@/components/use-error-message';
import { useLocalizedName } from '@/features/catalog/lib/localized-name';
import { sellableQty } from '@/features/catalog/lib/stock';
import { useReleaseOrder } from '@/features/restaurant/api/queries';
import { useHoldBack, useOrder, useOrders, useResumeOrder } from '../api/orders';
import { useChargeTypes, useCreateAdjustment, usePosSettings } from '../api/queries';
import type { ReceiptTarget } from '../components/receipt-dialog';
import { useAccess } from '@/features/auth/hooks/use-access';
import { holdAllowed } from '../lib/hold-allowed';
import { findByCode, matchProducts, parseQuantityPrefix } from '../lib/match-products';
import { useBarcodeScanner } from './use-barcode-scanner';
import type { OpenItemDraft } from '../store/cart-store';
import { useCart } from './use-cart';
import { useSaleProducts } from './use-sale-products';
import { useStockRule } from './use-stock-rule';
import { useSaleActions } from './use-sale-actions';

export const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  !!target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]');

/** Which keyboard map the screen uses: Modern (F2 search) or Classic (the old F1/F2/F5). */
export type PosShortcuts = 'modern' | 'classic';

export type AddSource = 'tap' | 'scan' | 'search';

/**
 * Everything the sale screen does, independent of how it looks: the cart, add rules (stock,
 * availability), search, scanner, keyboard, hold, tables and which dialog is open.
 * Both the Modern (POS-001) and Classic sale screens render from this, so they can't drift apart.
 */
export function usePosController({
  shortcuts = 'modern',
  selling = true,
  onSaleDone,
}: {
  shortcuts?: PosShortcuts;
  /** false on screens that only borrow the dialogs (Classic Tools): no scanner or sale keys. */
  selling?: boolean;
  /** The sale left this till (parked): Classic goes back to Current Sales. */
  onSaleDone?: () => void;
} = {}) {
  const { t, i18n } = useTranslation('pos');
  const nameOf = useLocalizedName();
  const cart = useCart();
  const stockRule = useStockRule();
  const sale = useSaleActions(cart);
  // Priced for the sale's order type (A-313), so search and scans show what will be charged.
  const { query: products, data: saleProducts } = useSaleProducts();
  const errorMessage = useErrorMessage();
  const chargeTypes = useChargeTypes();
  const createCharge = useCreateAdjustment();
  const resume = useResumeOrder();
  const { hasFeature, can } = useAccess();
  /** A-418: the cashier may sell open items (typed name and price), where the location allows it (A-428). */
  const posSettings = usePosSettings().data;
  const canOpenItem = can('pos.openItem') && posSettings?.openItemEnabled !== false;
  // Held sales, plus open unpaid ones with no table that aren't on this till (A-378).
  const openNoTable = (useOrders({ status: 'OPEN', pageSize: 100 }).data?.items ?? []).filter(
    (o) => !o.table && o.id !== cart.order?.id,
  ).length;
  // The same list the unpaid-sales check loads (one request, not two; FRONTEND_TICKET_PERF_03).
  const heldCount = (useOrders({ status: 'HELD', pageSize: 100 }).data?.total ?? 0) + openNoTable;

  // The bill this till kept (it survives reloads) may have been closed since on another screen.
  // Check it once against a fresh read when the screen opens; drop it if it's no longer open.
  const [openedAt] = useState(() => Date.now());
  const checkedOrder = useRef<string | null>(null);
  const savedOrder = useOrder(selling ? (cart.order?.id ?? null) : null);
  useEffect(() => {
    const o = savedOrder.data;
    if (!o || o.id !== cart.order?.id || checkedOrder.current === o.id) return;
    if (savedOrder.dataUpdatedAt < openedAt) return; // cached copy; wait for the fresh one
    checkedOrder.current = o.id;
    if (o.status === 'OPEN' || o.status === 'HELD') return;
    cart.clear();
    toast.info(t('staleOrder', { number: o.number }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedOrder.data, savedOrder.dataUpdatedAt]);

  const [query, setQuery] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchSeed, setSearchSeed] = useState('');
  const [customerOpen, setCustomerOpen] = useState(false);
  /** undefined = closed, null = whole bill, string = that item. */
  const [discountTarget, setDiscountTarget] = useState<string | null | undefined>(undefined);
  const [chargesOpen, setChargesOpen] = useState(false);
  const [priceLineId, setPriceLineId] = useState<string | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [holdOpen, setHoldOpen] = useState(false);
  const [mealOpen, setMealOpen] = useState(false);
  const [heldOpen, setHeldOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [receipt, setReceipt] = useState<(ReceiptTarget & { afterSale?: boolean }) | null>(null);
  const [returnOrderId, setReturnOrderId] = useState<string | null>(null);
  const [tablesMode, setTablesMode] = useState<'choose' | 'transfer' | 'merge' | null>(null);
  /** A-419: the bill being split (saved first), or null. */
  const [splitOrder, setSplitOrder] = useState<Order | null>(null);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [noteLineId, setNoteLineId] = useState<string | null>(null);
  const [openItemOpen, setOpenItemOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const draftBusy = cart.lines.length > 0 || !!cart.order;

  /** A-278: a delivery carries the location's default delivery charge (no PIN, like tapping it in Charges). */
  const addDeliveryCharge = () => {
    const type = chargeTypes.data?.find((c) => c.code === 'DELIVERY');
    if (!type || type.defaultValue === null) return;
    if (cart.adjustments.some((a) => a.kind === 'CHARGE' && a.chargeCode === 'DELIVERY')) return;
    createCharge.mutate(
      {
        kind: 'CHARGE',
        scope: 'ORDER',
        chargeCode: type.code,
        mode: type.mode,
        value: type.defaultValue,
      },
      {
        onSuccess: (adjustment) => {
          cart.addAdjustment(adjustment);
          toast.success(t('charge.added', { label: adjustment.label }));
        },
        onError: (e) => toast.error(errorMessage(e)),
      },
    );
  };

  /** Continue a table's open order on this terminal (REST-001 → REST-002). */
  const openTableOrder = (orderId: string, wasHeld = false) =>
    resume.mutate(orderId, {
      onSuccess: (order) => {
        // A held sale opened here goes back on hold if it's left unchanged (A-376).
        cart.loadOrder(order, wasHeld);
        setTablesMode(null);
        toast.success(t('tables.opened', { table: order.table?.name ?? order.number }));
      },
      onError: (e) => toast.error(errorMessage(e)),
    });

  /** A-419: another table's bill joins the one on the till (PIN + reason). */
  const mergeFrom = async (orderId: string, table: RestaurantTable) => {
    const number = table.orders.find((o) => o.id === orderId)?.number ?? '';
    if (await sale.mergeTable({ orderId, number, tableName: table.name })) setTablesMode(null);
  };

  /** A-419: save the bill, then choose what goes on the new one. */
  const startSplit = async () => {
    const order = await sale.prepareSplit();
    if (order) setSplitOrder(order);
  };

  const pickTable = async (table: RestaurantTable) => {
    const target = { id: table.id, name: table.name };
    if (tablesMode === 'transfer') {
      if (await sale.transferTable(target)) setTablesMode(null);
      return;
    }
    cart.setOrderType('DINE_IN', target);
    setTablesMode(null);
  };

  // Arriving from the Tables page: /pos?table=<free table> or /pos?order=<table's order>; from
  // the Orders page: /pos?order=<open or held sale>[&held=1] (A-376).
  const [params, setParams] = useSearchParams();
  const tableParam = params.get('table');
  const orderParam = params.get('order');
  useEffect(() => {
    if (!cart.key || (!tableParam && !orderParam)) return;
    setParams({}, { replace: true });
    if (draftBusy) {
      toast.warning(t('tables.draftBusy'));
    } else if (orderParam) {
      openTableOrder(orderParam, params.get('held') === '1');
    } else if (tableParam) {
      cart.setOrderType('DINE_IN', {
        id: tableParam,
        name: params.get('name') ?? tableParam,
      });
    }
    // Run once per arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.key, tableParam, orderParam]);

  const hold = async (label: string) => {
    try {
      const order = await sale.saveOrder('HELD', label || undefined);
      cart.clear();
      setHoldOpen(false);
      toast.success(t('hold.held', { number: order.number }));
      onSaleDone?.();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const add = (product: LocationProduct, source: AddSource = 'tap', quantity = 1): boolean => {
    const name = nameOf(product);
    if (!product.isAvailable) {
      toast.warning(t('itemUnavailable', { name }));
      return false;
    }
    // INV: never more than is in stock (at 0 it can't be sold) — unless the location warns
    // instead (A-405): then it's added and stock goes below zero at payment.
    const available = sellableQty(product);
    const inCart = cart.quantities[product.productId] ?? 0;
    if (inCart + quantity > available) {
      if (stockRule === 'WARN') {
        toast.warning(
          available <= 0
            ? t('stock.warnOut', { name })
            : t('stock.warnOnly', { count: available, name }),
        );
      } else {
        toast.warning(
          available <= 0 ? t('stock.out', { name }) : t('stock.only', { count: available, name }),
        );
        if (inCart >= available) return false;
        quantity = available - inCart;
      }
    }
    cart.add(product, quantity);
    setAnnouncement(t('added', { name }));
    if (source === 'scan') toast.success(t('added', { name }), { duration: 1500 });
    return true;
  };

  /** A-418: an open item is always its own line (no stock to check). */
  const addOpenItem = (item: OpenItemDraft) => {
    cart.addOpenItem(item);
    setAnnouncement(t('added', { name: item.name }));
  };

  const addById = (productId: string, quantity = 1): boolean => {
    const product = saleProducts?.find((p) => p.productId === productId);
    return product ? add(product, 'tap', quantity) : false;
  };

  /**
   * A Quick Pad tile. Unless the pad allows it (A-329), an item already on the bill isn't added
   * again: its line is selected so − / + change the quantity, and the cashier is told why. On a
   * dine-in bill, only the part new items go to counts (A-407).
   */
  const tapTile = (productId: string, addsMore: boolean): boolean => {
    const toParcel = cart.addTo === 'TAKEAWAY';
    const line = cart.lines.findLast((l) => l.productId === productId && l.parcel === toParcel);
    if (line && !addsMore) {
      cart.select(line.lineId);
      toast.info(t('alreadyOnBill', { name: nameOf(line.product ?? line.snapshot) }), {
        id: 'already-on-bill',
        duration: 2000,
      });
      return false;
    }
    return addById(productId);
  };

  const openSearch = (seed = '') => {
    setSearchSeed(seed);
    setSearchOpen(true);
  };

  // Inline search: names (English + translated), codes and barcodes of what's sold here.
  const { quantity: inlineQuantity, term } = parseQuantityPrefix(query);
  const results = useMemo(
    () => (term ? matchProducts(saleProducts ?? [], term, i18n.language) : null),
    [term, saleProducts, i18n.language],
  );

  // Enter: exact code/barcode or the only match is added; otherwise open POS-002 with the query.
  const submitSearch = () => {
    if (!term) return;
    const match =
      findByCode(saleProducts ?? [], term) ?? (results?.length === 1 ? results[0] : undefined);
    if (match) {
      add(match, 'search', inlineQuantity);
      setQuery('');
    } else if (results && results.length > 1) {
      openSearch(query);
      setQuery('');
    }
  };

  /** Classic F1 / New Sale: an empty or unsaved draft clears; a saved one goes through Cancel. */
  const holdBack = useHoldBack();
  const releaseOrder = useReleaseOrder();
  const newSale = async () => {
    // A saved order with new items not saved: save or clear them first (A-337).
    if (cart.order && cart.unsaved > 0) return void toast.info(t('classic.saveOrClearFirst'));
    // A saved order nobody changed (A-340): put it back where it was (a held sale on hold, a
    // table's bill on its table, anything else open) and start the next customer. Cancelling it
    // is Cancel Sale's job.
    if (cart.order && !cart.edited) {
      const { id } = cart.order;
      await (cart.backToHold ? holdBack : releaseOrder).mutateAsync(id).catch(() => undefined);
      cart.clear();
      return;
    }
    // A bill with no items can still carry discounts or charges: clear those too.
    if (!draftBusy && !cart.adjustments.length) return;
    await sale.cancelSale();
  };

  /**
   * A-419: after a split, leave this bill on its table and open the new one on the till (to take
   * its payment). The bill left behind is saved already.
   */
  const openSplitBill = async (orderId: string) => {
    const left = cart.order?.id;
    setSplitOrder(null);
    cart.clear();
    if (left) await releaseOrder.mutateAsync(left).catch(() => undefined);
    openTableOrder(orderId);
  };

  const editing = cart.lines.find((l) => l.lineId === editingLineId);
  const dialogOpen =
    !!editing ||
    payOpen ||
    holdOpen ||
    heldOpen ||
    historyOpen ||
    !!receipt ||
    !!returnOrderId ||
    searchOpen ||
    customerOpen ||
    discountTarget !== undefined ||
    chargesOpen ||
    !!priceLineId ||
    !!tablesMode ||
    !!splitOrder ||
    deliveryOpen ||
    openItemOpen ||
    !!noteLineId;

  useBarcodeScanner((code) => {
    const product = findByCode(saleProducts ?? [], code);
    if (product) add(product, 'scan');
    else toast.error(t('barcodeNotFound', { code }));
  }, selling && !dialogOpen);

  // Keyboard. Modern: F2 → POS-002, / → inline search. Classic: F1 new sale, F2 park, F5 find.
  // Both: + / − / Delete / ↑ ↓ act on the selected line.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (dialogOpen || !selling) return;
      if (shortcuts === 'classic') {
        if (e.key === 'F1') {
          e.preventDefault();
          void newSale();
          return;
        }
        if (e.key === 'F2') {
          e.preventDefault();
          // Same rule as the Hold button (A-341): not for a table, nor a saved order that goes
          // back with Next Customer.
          if (holdAllowed(cart, hasFeature('KOT'))) setHoldOpen(true);
          return;
        }
        if (e.key === 'F5') {
          e.preventDefault();
          openSearch();
          return;
        }
      } else {
        if (e.key === 'F2') {
          e.preventDefault();
          openSearch(query);
          setQuery('');
          return;
        }
        if (e.key === '/' && !isTyping(e.target)) {
          e.preventDefault();
          searchRef.current?.focus();
          return;
        }
      }
      if (isTyping(e.target)) return;
      const index = cart.lines.findIndex((l) => l.lineId === cart.selectedId);
      const selected = cart.lines[index];
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!cart.lines.length) return;
        e.preventDefault();
        const next =
          index < 0
            ? e.key === 'ArrowDown'
              ? 0
              : cart.lines.length - 1
            : Math.max(
                0,
                Math.min(cart.lines.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)),
              );
        cart.select(cart.lines[next]?.lineId ?? null);
        return;
      }
      if (!selected) return;
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        void sale.setQuantity(selected.lineId, selected.quantity + 1);
      } else if (e.key === '-') {
        e.preventDefault();
        // Not below what the kitchen already has (A-343): that's Remove, with PIN.
        if (selected.quantity > Math.max(1, selected.sent))
          void sale.setQuantity(selected.lineId, selected.quantity - 1);
      } else if (e.key === 'Delete') {
        e.preventDefault();
        const name = nameOf(selected.product ?? selected.snapshot);
        void sale
          .remove(selected.lineId)
          .then((ok) => ok && setAnnouncement(t('removed', { name })));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  /** After a successful payment: clear the draft and show the receipt (Modern flow). */
  const paid = (order: Order) => {
    // Read before clearing: a phone order paid later had everything at the kitchen already, so
    // its KOT doesn't print again (as on the classic Paid screen, A-330 / A-408).
    const newForKitchen = cart.lines.some((l) => l.quantity > l.sent);
    setPayOpen(false);
    cart.clear();
    setSheetOpen(false);
    setReceipt({ orderId: order.id, afterSale: true, newForKitchen });
  };

  /**
   * Open payment. A pay-first dine-in (A-408) first sends its new items to the kitchen and hands
   * the tickets to `printKots`, so the KOT is out before the customer pays and gets the bill.
   */
  const starting = useRef(false);
  const startPay = async (printKots: (kots: Kot[]) => void) => {
    if (starting.current) return;
    if (cart.sendBeforePay) {
      starting.current = true;
      try {
        const kots = await sale.sendToKitchen();
        if (!kots) return;
        printKots(kots);
      } finally {
        starting.current = false;
      }
    }
    setPayOpen(true);
  };

  const bill = () => void sale.bill().then((order) => order && setReceipt({ orderId: order.id }));

  return {
    cart,
    sale,
    products,
    nameOf,
    add,
    addById,
    tapTile,
    newSale,
    hold,
    heldCount,
    draftBusy,
    bill,
    paid,
    // Search
    query,
    setQuery,
    term,
    results,
    inlineQuantity,
    submitSearch,
    searchRef,
    openSearch,
    searchOpen,
    setSearchOpen,
    searchSeed,
    // Dialogs
    sheetOpen,
    setSheetOpen,
    editing,
    setEditingLineId,
    customerOpen,
    setCustomerOpen,
    discountTarget,
    setDiscountTarget,
    chargesOpen,
    setChargesOpen,
    priceLineId,
    setPriceLineId,
    payOpen,
    startPay,
    setPayOpen,
    holdOpen,
    setHoldOpen,
    mealOpen,
    setMealOpen,
    heldOpen,
    setHeldOpen,
    historyOpen,
    setHistoryOpen,
    receipt,
    setReceipt,
    returnOrderId,
    setReturnOrderId,
    tablesMode,
    setTablesMode,
    pickTable,
    mergeFrom,
    splitOrder,
    setSplitOrder,
    startSplit,
    openSplitBill,
    openTableOrder,
    deliveryOpen,
    setDeliveryOpen,
    addDeliveryCharge,
    noteLineId,
    setNoteLineId,
    canOpenItem,
    openItemOpen,
    setOpenItemOpen,
    addOpenItem,
    announcement,
  };
}

export type PosController = ReturnType<typeof usePosController>;
