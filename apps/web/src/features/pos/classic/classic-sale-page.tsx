import {
  ClassicButton,
  ConfirmDialog,
  PagedTileGrid,
  Sheet,
  SheetContent,
  SheetTitle,
  Skeleton,
  toast,
} from '@rbp/ui';
import { cn, formatMoney } from '@rbp/utils';
import {
  BanIcon,
  BanknoteIcon,
  ChefHatIcon,
  ChevronUpIcon,
  MinusIcon,
  PauseCircleIcon,
  PencilIcon,
  PencilLineIcon,
  PercentIcon,
  PhoneIcon,
  PlusIcon,
  ReceiptIcon,
  ReceiptTextIcon,
  SearchIcon,
  SoupIcon,
  Trash2Icon,
  TriangleAlertIcon,
  Undo2Icon,
  UserIcon,
  UtensilsIcon,
  XIcon,
  PackageIcon,
  ArmchairIcon,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import type { OrderTotals } from '@rbp/types';
import { localeFor } from '@/app/i18n';
import { useKotPrinter } from '@/features/kitchen/components/use-kot-printer';
import { useAccess } from '@/features/auth/hooks/use-access';
import { QueryError } from '@/components/query-error';
import { Screen } from '@/components/screen';
import { ClassicFrame } from '@/layouts/classic/classic-frame';
import { NeedsApi } from '@/components/needs-api';
import { useMediaQuery } from '@/lib/use-media-query';
import { useErrorMessage } from '@/components/use-error-message';
import { usePosSettings } from '../api/queries';
import { PhoneOrderDialog } from '../components/phone-order-dialog';
import { customerLabel } from '../lib/draft-customer';
import type { DraftCustomer } from '../store/cart-store';
import { OrderTypeBar } from '../components/order-type-bar';
import { PosDialogs } from '../components/pos-dialogs';
import { usePadModel } from '../hooks/use-pad-model';
import { useStockRule } from '../hooks/use-stock-rule';
import { useTileLayout } from '../hooks/use-tile-layout';
import { holdAllowed } from '../lib/hold-allowed';
import { useStableCallback } from '@/lib/use-stable-callback';
import { productsUnder } from '../lib/products-under';
import { usePosController } from '../hooks/use-pos-controller';
import { ClassicCashPayment } from './classic-cash-payment';
import { ClassicItemTile } from './classic-item-tile';
import { strengthOf } from './tile-colors';
import { COLUMN_BUTTON, ClassicPosColumn } from './classic-pos-column';

/**
 * Classic sale screen (old frmRolexSale), left to right: category column, item tiles (3×6 or more, as fits), the
 * bill with its TOTAL and Remove / Edit / Discount / Charges, and the action column
 * ending in a tall CASH. Each tap adds one; − / + or Edit change the quantity.
 * Runs on the same controller as POS-001, so stock, PIN and table rules are identical.
 */
/** A wrapped grid button (Needs API) styled like the grid's own buttons. */
const GRID_CELL =
  'w-full [&>button]:min-h-12 [&>button]:w-full [&>button]:flex-col [&>button]:gap-0.5 [&>button]:px-1 [&>button]:text-sm [&>button]:font-semibold [&>button:disabled]:bg-muted [&>button:disabled]:text-muted-foreground [&>button:disabled]:opacity-70 [&>button:disabled]:shadow-none';

export function ClassicSalePage() {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const navigate = useNavigate();
  // Every finished sale (paid, parked, put on its table) goes back to Current Sales.
  const toCurrentSales = () => navigate('/pos/current');
  // Printing from the Paid screen closes it at once, but the print runs here (PosDialogs): leave
  // for Current Sales only once it has been sent, or leaving would cancel it.
  const leaveAfterPrint = useRef(false);
  const pos = usePosController({ shortcuts: 'classic', onSaleDone: toCurrentSales });
  useEffect(() => {
    if (leaveAfterPrint.current && !pos.receipt) {
      leaveAfterPrint.current = false;
      toCurrentSales();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos.receipt]);
  const { cart, sale, nameOf } = pos;
  const { hasFeature, can } = useAccess();
  const pad = usePadModel();
  const stockRule = useStockRule();
  const [openCategory, setOpenCategory] = useState<string | null>(null);
  const [subcategory, setSubcategory] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  // Phones: items fill the screen; the bill slides up from a bottom bar (CASH stays on the bar).
  const phone = useMediaQuery('(max-width: 767.98px)');
  const [billOpen, setBillOpen] = useState(false);
  // As many tiles as the screen fits, so less paging on bigger tills.
  const gridRef = useRef<HTMLDivElement>(null);
  // Columns: the Quick Pad's "Items per row" if set, else as many as fit.
  const tiles = useTileLayout(
    gridRef,
    phone ? { columns: 2, rows: 3 } : { columns: 3, rows: 4 },
    undefined,
    pad.tileColumns,
  );
  // Prints kitchen tickets at the till (phone orders, pay-first dine-in, A-408).
  const kotPrinter = useKotPrinter();
  const pay = () => {
    // Dine-in waits for the kitchen (location setting, A-328): the button still takes the tap so
    // a touch till can say why, where a disabled button would just ignore it.
    if (cart.kitchenFirst) return void toast.info(t('classic.kitchenFirstToast'));
    setBillOpen(false);
    // Pay-first dine-in: its KOT goes to the kitchen and prints before payment (A-408).
    void pos.startPay((kots) => kotPrinter.printAtTill(kots, null));
  };
  // Whether this payment has anything the kitchen hasn't had (read as the cash screen opens,
  // before paying clears the till): a phone order paid later doesn't print its KOT again.
  const newForKitchen = useRef(true);
  useEffect(() => {
    if (pos.payOpen) newForKitchen.current = cart.lines.some((l) => l.quantity > l.sent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos.payOpen]);
  const kitchenNote = cart.kitchenFirst && (
    <span className="text-sm leading-tight font-semibold normal-case">
      {t('classic.kitchenFirst')}
    </span>
  );

  // Arriving from Current Sales with "Cash Pay": open the cash screen once the bill is loaded.
  const [params, setParams] = useSearchParams();
  const payParam = params.get('pay');
  useEffect(() => {
    if (payParam && cart.lines.length > 0) {
      setParams({}, { replace: true });
      if (cart.kitchenFirst) toast.info(t('classic.kitchenFirstToast'));
      else void pos.startPay((kots) => kotPrinter.printAtTill(kots, null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payParam, cart.lines.length]);

  // A parent category with subcategories opens on its first one (no "All" chip, A-318); a chip
  // per subcategory, plus one named after the parent for items filed directly under it, so none
  // are hidden. Without subcategories it shows its own items.
  const roots = pad.model?.childrenOf(null) ?? [];
  const root = pad.model?.byId.get(openCategory ?? '') ?? roots[0];
  const subcategories = root ? (pad.model?.childrenOf(root.id) ?? []) : [];
  const chips =
    root && subcategories.length > 0 && root.products.length > 0
      ? [...subcategories, root]
      : subcategories;
  const filter = chips.find((c) => c.id === subcategory) ?? chips[0];
  const scopeId = filter?.id ?? root?.id;
  const items =
    !pad.model || !scopeId
      ? []
      : root && scopeId === root.id && chips.length > 0
        ? // The parent's own chip: only the items directly under it.
          root.products.map((product) => ({ product, category: root }))
        : productsUnder(pad.model, scopeId);
  const openRoot = (id: string) => {
    setOpenCategory(id);
    setSubcategory(null);
  };

  // One per tap; bigger quantities via − / + on the line, or Edit.
  const addTile = useStableCallback(
    (productId: string) => void pos.tapTile(productId, pad.tapAddsMore),
  );

  const lines = [...cart.lines].reverse(); // newest on top, as before
  // The item just added (or changed) becomes the selected line, so − / +, Remove and Edit work
  // on it straight away without a tap on the bill.
  const touched = cart.lastTouchedId;
  useEffect(() => {
    if (touched) cart.select(touched);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touched]);
  const renderLine = (l: (typeof lines)[number], fresh: boolean) => {
    const isSelected = l.lineId === cart.selectedId;
    return (
      <tr
        key={l.lineId}
        aria-selected={isSelected}
        className={cn(
          'cursor-pointer border-b transition-colors duration-150 last:border-b-0',
          // Newest is on top: a new line slides down into place.
          'motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in motion-safe:slide-in-from-top-2',
          // Added on this till and not saved yet (A-333).
          fresh && 'bg-status-warning/15',
          isSelected && 'bg-classic-selected font-semibold',
          !l.sellable && 'text-destructive',
        )}
        // No double-tap shortcut to the editor: quick taps on + read as a double click
        // and opened it. Only the Edit button opens it.
        onClick={() => cart.select(isSelected ? null : l.lineId)}
      >
        <td className={cn('px-2 py-1.5 xl:px-3', fresh && 'border-l-4 border-l-status-warning')}>
          <button
            type="button"
            className="text-left focus-ring"
            onClick={(e) => {
              e.stopPropagation();
              cart.select(isSelected ? null : l.lineId);
            }}
          >
            {nameOf(l.product ?? l.snapshot)}
          </button>
          {cart.order && l.routed && l.sent > 0 && (
            <ChefHatIcon
              role="img"
              aria-label={t('classic.sentToKitchen')}
              className="ml-1 inline size-4 align-[-2px] text-status-success"
            />
          )}
          {cart.order && !fresh && l.quantity > l.saved && (
            <span className="ml-1.5 inline-block rounded-full bg-status-warning/25 px-1.5 text-xs font-semibold whitespace-nowrap">
              {t('classic.newOnLine', { count: l.quantity - l.saved })}
            </span>
          )}
          {l.parcel ? (
            // A-407: a takeaway item on the table's bill.
            <span className="ml-1.5 inline-flex items-center gap-0.5 rounded-full border border-status-warning px-1.5 text-xs font-bold tracking-wide whitespace-nowrap text-status-warning-fg uppercase">
              <PackageIcon className="size-3" aria-hidden />
              {t('parcel.badge')}
            </span>
          ) : (
            cart.parcels && (
              // Beside parcel items, the ones eaten at the table say so too.
              <span className="ml-1.5 inline-flex items-center gap-0.5 rounded-full border border-primary px-1.5 text-xs font-bold tracking-wide whitespace-nowrap text-primary uppercase">
                <ArmchairIcon className="size-3" aria-hidden />
                {t('parcel.table')}
              </span>
            )
          )}
          {l.note && <span className="block text-xs italic">{l.note}</span>}
        </td>
        <td className="px-2 py-1.5 text-right tabular xl:px-3">
          {isSelected ? (
            // − / + right on the line: "one more" is a single tap.
            <span className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className={STEP}
                // Not below what the kitchen already has (A-343): that's a cancellation, done
                // with Remove (PIN + what happens to the food), not a quick tap.
                disabled={l.quantity <= Math.max(1, l.sent) || sale.saving}
                aria-label={t('decrease', { name: nameOf(l.product ?? l.snapshot) })}
                onClick={() => void sale.setQuantity(l.lineId, l.quantity - 1)}
              >
                <MinusIcon aria-hidden />
              </button>
              <span
                key={l.quantity}
                className="inline-block min-w-6 text-center motion-safe:animate-in motion-safe:duration-150 motion-safe:zoom-in-75"
              >
                {l.quantity}
              </span>
              <button
                type="button"
                className={STEP}
                disabled={sale.saving}
                aria-label={t('increase', { name: nameOf(l.product ?? l.snapshot) })}
                onClick={() => void sale.setQuantity(l.lineId, l.quantity + 1)}
              >
                <PlusIcon aria-hidden />
              </button>
            </span>
          ) : (
            <span
              key={l.quantity}
              className="inline-block motion-safe:animate-in motion-safe:duration-150 motion-safe:zoom-in-75"
            >
              {l.quantity}
            </span>
          )}
        </td>
        <td className="px-2 py-1.5 text-right whitespace-nowrap tabular xl:px-3">
          {formatAmount(l.itemTotal.amount, locale)}
        </td>
      </tr>
    );
  };
  // A saved order splits its bill: what was added here and isn't saved yet on top, then what's
  // on the order (A-333). A new sale is all new, so it stays one list.
  const sectionRow = (label: ReactNode, tone: 'new' | 'saved') => (
    <tr
      key={tone}
      className={cn(
        'border-b text-xs font-bold tracking-wide uppercase',
        tone === 'new' ? 'bg-status-warning/30' : 'bg-muted/60 text-muted-foreground',
      )}
    >
      <th
        colSpan={3}
        scope="colgroup"
        className={cn(
          'px-2 py-1 text-left xl:px-3',
          tone === 'new' && 'border-l-4 border-l-status-warning',
        )}
      >
        {label}
      </th>
    </tr>
  );
  const freshLines = lines.filter((l) => l.saved === 0);
  const savedLines = lines.filter((l) => l.saved > 0);
  const newHeading = sectionRow(
    <>
      {t('classic.newHeading')} · <span className="text-destructive">{t('classic.notSaved')}</span>
    </>,
    'new',
  );
  // A new sale is all new: the same "not saved" look, until it's paid, held or sent (A-339).
  const sections = cart.order ? (
    <>
      {freshLines.length > 0 && newHeading}
      {freshLines.map((l) => renderLine(l, true))}
      {sectionRow(t('classic.onOrder', { number: cart.order.number }), 'saved')}
      {savedLines.map((l) => renderLine(l, false))}
    </>
  ) : (
    lines.length > 0 && (
      <>
        {newHeading}
        {lines.map((l) => renderLine(l, true))}
      </>
    )
  );
  // Units not saved anywhere yet: added to a saved order, or the whole new sale.
  const unsavedUnits = cart.order ? cart.unsaved : cart.lines.reduce((n, l) => n + l.quantity, 0);
  const selected = cart.lines.find((l) => l.lineId === cart.selectedId);
  const itemCount = cart.totals?.itemCount ?? 0;

  /**
   * Add to Table, one press (spec: the KOT prints when the order is saved to the table): save,
   * send the new items to the kitchen, and free the till. No table yet: pick one first, then
   * carry on automatically.
   */
  const finishTable = async (sent: boolean) => {
    if (await sale.leaveTable({ justSaved: sent })) toCurrentSales();
  };
  /**
   * Phone order (A-330): a takeaway / delivery the customer phoned in. Send to Kitchen holds it under
   * an optional label, sends it to the kitchen and prints its KOT in one press; it's paid from
   * Current Sales when they come, by whatever method they choose.
   */
  const [phoneOpen, setPhoneOpen] = useState(false);
  // The Phone order box keeps the caller's number and name while items are added (A-375);
  // they're cleared once the bill is empty again (saved, cleared or a new sale).
  const [phoneDraft, setPhoneDraft] = useState(0);
  const [hadLines, setHadLines] = useState(cart.lines.length > 0);
  if (hadLines !== cart.lines.length > 0) {
    setHadLines(cart.lines.length > 0);
    if (cart.lines.length === 0) setPhoneDraft((n) => n + 1);
  }
  const errorMessage = useErrorMessage();
  const canPhoneOrder =
    cart.restaurant && cart.orderType !== 'DINE_IN' && hasFeature('KOT') && cart.unsent > 0;
  const phoneOrder = async ({
    label,
    customer,
  }: {
    label: string;
    customer: DraftCustomer | null;
  }) => {
    const done = await sale.phoneOrder(label, customer?.id ?? null);
    if (!done) return;
    setPhoneOpen(false);
    // The kitchen sees who it's for: name and phone when a customer was picked.
    kotPrinter.printAtTill(done.kots, customer ? customerLabel(customer) : label || null);
    cart.clear();
    toast.success(t('classic.phoneOrderHeld', { number: done.order.number }));
    toCurrentSales();
  };
  const saveToTable = async () => {
    // Nothing new for the kitchen (e.g. just looked at the bill): only put it back on the table.
    if (cart.unsent === 0) return void finishTable(false);
    const kots = await sale.sendToKitchen();
    if (!kots) return;
    // The KOT always prints (A-314, A-408): no Print / Skip question. With a kitchen screen the
    // tickets are already in the kitchen, so nothing prints (A-389).
    kotPrinter.printAtTill(kots);
    void finishTable(true);
  };
  // The button that saves new items on a saved order (A-333).
  const saveButtonName =
    cart.restaurant && cart.orderType === 'DINE_IN'
      ? t('classic.addToTable')
      : canPhoneOrder
        ? t('classic.addToPhoneOrder')
        : t('classic.park');
  /**
   * A saved order with items added here and not saved (A-337): the column offers save (Add to
   * Table / Add to Phone Order) or Clear New Items, which takes the bill back to what's on the
   * order; Next Customer and Current Sales ask first (A-360).
   */
  const pendingNew = !!cart.order && cart.unsaved > 0;
  // Which buttons the column shows (A-341): only what makes sense for what's on the till.
  const isNewSale = !cart.order && cart.lines.length > 0;
  const savedUnchanged = !!cart.order && !pendingNew;
  const dineIn = cart.restaurant && cart.orderType === 'DINE_IN';
  const showHold = holdAllowed(cart, hasFeature('KOT'));
  const showShortBill = savedUnchanged && dineIn && !!cart.table;
  const shortBill = () =>
    void sale
      .bill()
      .then((order) => order && pos.setReceipt({ orderId: order.id, direct: 'bill' }));
  const [leaving, setLeaving] = useState(false);
  const clearNew = () => {
    if (!cart.order) return;
    for (const l of cart.lines) {
      if (l.saved === 0) cart.remove(l.lineId);
      else if (l.quantity > l.saved) cart.setQuantity(l.lineId, l.saved);
    }
    cart.select(null);
    toast.info(t('classic.unsavedLeave.discarded', { number: cart.order.number }));
  };
  const saveAndLeave = async () => {
    if (!cart.order) return;
    const number = cart.order.number;
    setLeaving(true);
    try {
      if (cart.table) return void (await saveToTable());
      if (canPhoneOrder) {
        const done = await sale.phoneOrder('', cart.customer?.id ?? null);
        if (!done) return;
        kotPrinter.printAtTill(
          done.kots,
          cart.customer ? customerLabel(cart.customer) : (done.order.holdLabel ?? null),
        );
      } else {
        try {
          await sale.saveOrder('HELD');
        } catch (e) {
          toast.error(errorMessage(e));
          return;
        }
      }
      cart.clear();
      toast.success(t('classic.unsavedLeave.saved', { number }));
      toCurrentSales();
    } finally {
      setLeaving(false);
    }
  };
  /**
   * Leaving with something unsaved (A-360): Current Sales (or Next Customer on a saved order) asks
   * once. Save does what the sale's save button does (Add to Table, Phone Order / Add to Phone
   * Order, Hold); Clear Items drops only what isn't saved (the whole sale if it's new); Stay
   * closes.
   */
  const [leaveTo, setLeaveTo] = useState<'current' | 'next' | null>(null);
  /**
   * A saved order with every item removed (A-384): it may still be a swap (remove the egg kottu,
   * add the chicken one), so it stays while on the till; leaving asks once whether to cancel it
   * (no second PIN, each removal was approved) or keep it open.
   */
  const emptySaved = !!cart.order && cart.lines.length === 0;
  const [emptyLeave, setEmptyLeave] = useState<'current' | 'next' | 'tools' | null>(null);
  const goOn = (to: 'current' | 'next' | 'tools') => {
    if (to === 'current') toCurrentSales();
    else if (to === 'tools') navigate('/pos/tools');
    else pos.newSale();
  };
  const emptyCancel = async () => {
    const to = emptyLeave;
    setEmptyLeave(null);
    if (!(await sale.cancelEmptyOrder())) return;
    // Next Customer: the till is already clear for one.
    if (to && to !== 'next') goOn(to);
  };
  const emptyKeep = () => {
    const to = emptyLeave;
    setEmptyLeave(null);
    if (to) goOn(to);
  };
  const unsavedLines = cart.lines.flatMap((l) => {
    const added = cart.order ? l.quantity - l.saved : l.quantity;
    return added > 0 ? [`${nameOf(l.product ?? l.snapshot)} × ${added}`] : [];
  });
  const leaveSave = () => {
    setLeaveTo(null);
    if (cart.order) return void saveAndLeave();
    if (dineIn) return addToTable();
    if (canPhoneOrder) return setPhoneOpen(true);
    pos.setHoldOpen(true);
  };
  /** Clear Items (A-365): only what isn't saved goes (the whole sale if it's new), then on. */
  const leaveClear = async () => {
    const to = leaveTo;
    setLeaveTo(null);
    if (cart.order) {
      clearNew();
      // Next Customer: the order goes back where it was (held / on its table).
      if (to === 'next') return void pos.newSale();
    } else if (!(await sale.cancelSale())) {
      return;
    }
    if (to === 'current') toCurrentSales();
  };
  const sendAfterPick = useRef(false);
  const addToTable = () => {
    if (cart.table) {
      void saveToTable();
    } else {
      sendAfterPick.current = true;
      pos.setTablesMode('choose');
    }
  };
  // The table was picked (or the picker closed without one): finish what Add to Table started.
  useEffect(() => {
    if (!sendAfterPick.current || pos.tablesMode) return;
    sendAfterPick.current = false;
    if (cart.table) void saveToTable();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos.tablesMode, cart.table]);

  const title = cart.restaurant && cart.table ? t('classic.tableSales') : t('classic.sales');
  // The header says which bill this is: table and, once saved, its order number.
  const heading = [
    title,
    cart.table?.name,
    cart.order ? t('orderNumber', { number: cart.order.number }) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const billSection = (
    <section
      aria-labelledby="classic-bill-heading"
      className="flex h-full min-h-0 flex-col gap-1.5 md:col-start-2 md:row-span-2 md:row-start-1 md:border-l-8 md:border-classic-rail md:pl-2 lg:col-start-3 lg:row-span-1"
    >
      <h2 id="classic-bill-heading" className="sr-only">
        {t('sale')}
      </h2>
      {cart.restaurant && (
        <OrderTypeBar
          compact
          cart={cart}
          onChooseTable={() => pos.setTablesMode('choose')}
          onTransfer={() => pos.setTablesMode('transfer')}
          onMerge={can('pos.order.merge') ? () => pos.setTablesMode('merge') : undefined}
          onSplit={can('pos.order.split') ? () => void pos.startSplit() : undefined}
          onEditDelivery={() => pos.setDeliveryOpen(true)}
        />
      )}
      <div className="min-h-32 flex-1 overflow-y-auto rounded-lg border bg-card shadow-xs">
        <table className="w-full text-base">
          <thead className="sticky top-0 border-b bg-muted text-left text-xs tracking-wide text-muted-foreground uppercase">
            <tr>
              <th className="px-2 py-2 font-semibold xl:px-3">{t('classic.itemName')}</th>
              <th className="px-2 py-2 text-right font-semibold xl:px-3">
                {t('classic.qtyShort')}
              </th>
              <th className="px-2 py-2 text-right font-semibold xl:px-3">{t('total')}</th>
            </tr>
          </thead>
          <tbody>{sections}</tbody>
        </table>
        {lines.length === 0 && (
          <p className="p-4 text-center text-muted-foreground motion-safe:animate-in motion-safe:duration-300 motion-safe:fade-in">
            {t('emptyHint')}
          </p>
        )}
      </div>
      {unsavedUnits > 0 && (
        <div
          role="status"
          className="flex shrink-0 items-start gap-2 rounded-md bg-status-warning/20 px-2.5 py-1.5 text-sm leading-snug"
        >
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            <span className="font-bold text-destructive">
              {t('classic.unsaved', { count: unsavedUnits })}
            </span>{' '}
            {t('classic.unsavedHow', { button: saveButtonName })}
          </span>
        </div>
      )}
      <BillTotal
        totals={cart.totals}
        itemCount={itemCount}
        locale={locale}
        // Tap the Discount line to see, remove or change the discounts (A-369).
        onDiscount={() => pos.setDiscountTarget(null)}
      />
      <div className="grid grid-cols-4 gap-1.5 [&_svg]:size-5! [&>button]:min-h-12 [&>button]:flex-col [&>button]:gap-0.5 [&>button]:px-1 [&>button]:text-sm [&>button]:font-semibold [&>button:disabled]:bg-muted [&>button:disabled]:text-muted-foreground [&>button:disabled]:opacity-70 [&>button:disabled]:shadow-none">
        <ClassicButton
          tone="cancel"
          disabled={!selected}
          onClick={() => {
            if (!selected) return;
            const name = nameOf(selected.product ?? selected.snapshot);
            // Only once it's really gone: a saved item first asks kitchen / PIN / reason.
            void sale
              .remove(selected.lineId)
              .then((ok) => ok && toast.info(t('removed', { name })));
          }}
        >
          <Trash2Icon aria-hidden /> {t('classic.remove')}
        </ClassicButton>
        <ClassicButton
          tone="find"
          disabled={!selected}
          onClick={() => selected && pos.setEditingLineId(selected.lineId)}
        >
          <PencilIcon aria-hidden /> {t('classic.edit')}
        </ClassicButton>
        <NeedsApi capability="saleAdjustments" className={GRID_CELL}>
          <ClassicButton
            tone="plain"
            disabled={cart.lines.length === 0}
            // Opens on the whole bill; an item can be picked in the dialog.
            onClick={() => pos.setDiscountTarget(null)}
          >
            <PercentIcon aria-hidden /> {t('classic.discount')}
          </ClassicButton>
        </NeedsApi>
        <NeedsApi capability="saleAdjustments" className={GRID_CELL}>
          <ClassicButton
            tone="plain"
            disabled={cart.lines.length === 0}
            onClick={() => pos.setChargesOpen(true)}
          >
            <ReceiptIcon aria-hidden /> {t('classic.charges')}
          </ClassicButton>
        </NeedsApi>
      </div>
      {/* Portrait tablets: CASH sits under the bill (the action row scrolls). */}
      <ClassicButton
        tone="cash"
        className="hidden min-h-14 shrink-0 text-2xl md:flex lg:hidden"
        disabled={!cart.payable || sale.saving}
        aria-disabled={cart.kitchenFirst || undefined}
        onClick={pay}
      >
        <span className="flex flex-col items-center">
          {t('classic.cash')}
          {kitchenNote}
        </span>
      </ClassicButton>
    </section>
  );

  return (
    <ClassicFrame
      title={heading}
      column={
        <ClassicPosColumn
          // With anything unsaved, both first ask: save, clear and go, or stay (A-360).
          onNewSale={() =>
            emptySaved
              ? setEmptyLeave('next')
              : pendingNew
                ? setLeaveTo('next')
                : void pos.newSale()
          }
          showNext={!!cart.order}
          onCurrentSales={() =>
            emptySaved
              ? setEmptyLeave('current')
              : unsavedUnits > 0
                ? setLeaveTo('current')
                : toCurrentSales()
          }
          onTools={emptySaved ? () => setEmptyLeave('tools') : undefined}
          leading={
            <>
              {hasFeature('HR') && isNewSale && (
                <ClassicButton
                  tone="staffMeal"
                  className={COLUMN_BUTTON}
                  // A fresh sale only, same rule as the cart panel: saved orders are paid or cancelled.
                  disabled={!cart.payable || sale.saving}
                  onClick={() => pos.setMealOpen(true)}
                >
                  <SoupIcon aria-hidden />
                  {t('classic.staffMeal')}
                </ClassicButton>
              )}
              {/* A table is its own hold, and a saved order goes back with Next Customer. */}
              {showHold && (
                <ClassicButton
                  tone="plain"
                  className={COLUMN_BUTTON}
                  disabled={sale.saving}
                  onClick={() => pos.setHoldOpen(true)}
                >
                  <PauseCircleIcon aria-hidden />
                  <span>
                    {t('classic.park')}{' '}
                    <kbd className="hidden text-xs opacity-70 xl:inline">F2</kbd>
                  </span>
                </ClassicButton>
              )}
              {(cart.lines.length > 0 || cart.order) && (
                <ClassicButton
                  tone="cancel"
                  className={COLUMN_BUTTON}
                  disabled={sale.saving}
                  // A saved order is cancelled with PIN + reason; a new sale is only cleared.
                  // A cancelled saved order is done: back to Current Sales, like a paid one (A-345).
                  onClick={() =>
                    cart.order
                      ? void (emptySaved ? sale.cancelEmptyOrder() : sale.cancelSale()).then(
                          (done) => done && toCurrentSales(),
                        )
                      : setConfirmCancel(true)
                  }
                >
                  <BanIcon aria-hidden />
                  {cart.order ? t('classic.cancelSale') : t('classic.clearSale')}
                </ClassicButton>
              )}
              <ClassicButton tone="find" className={COLUMN_BUTTON} onClick={() => pos.openSearch()}>
                <SearchIcon aria-hidden />
                {/* Label and its key stay on one line under the icon. */}
                <span>
                  {t('classic.findItem')}{' '}
                  <kbd className="hidden text-xs opacity-70 xl:inline">F5</kbd>
                </span>
              </ClassicButton>
              {/* A-418: an item not in the catalogue, typed name and price. */}
              {pos.canOpenItem && (
                <NeedsApi capability="openItem" className={cn(COLUMN_BUTTON, 'flex')}>
                  <ClassicButton
                    tone="find"
                    className={COLUMN_BUTTON}
                    disabled={sale.saving}
                    onClick={() => pos.setOpenItemOpen(true)}
                  >
                    <PencilLineIcon aria-hidden />
                    {t('openItem.button')}
                  </ClassicButton>
                </NeedsApi>
              )}
              {cart.customer ? (
                // Picked: the name is the label, tinted so it reads as "set", with a corner × to
                // go back to walk-in (a sibling, not nested, so both stay real buttons).
                <div className={cn(COLUMN_BUTTON, 'relative flex')}>
                  <ClassicButton
                    tone="customer"
                    className="w-full flex-col gap-0 px-7 ring-2 ring-primary"
                    onClick={() => pos.setCustomerOpen(true)}
                  >
                    <span className="text-xs font-semibold opacity-70">
                      {t('classic.customer')}
                    </span>
                    <span className="line-clamp-2 max-w-full text-base leading-tight break-words">
                      {cart.customer.name}
                    </span>
                  </ClassicButton>
                  <button
                    type="button"
                    className="absolute top-1 right-1 flex size-8 items-center justify-center rounded-full text-muted-foreground focus-ring hover:bg-foreground/10 active:bg-foreground/15"
                    aria-label={t('customer.remove', { name: cart.customer.name })}
                    onClick={() => cart.setCustomer(null)}
                  >
                    <XIcon className="size-4" aria-hidden />
                  </button>
                </div>
              ) : (
                <ClassicButton
                  tone="customer"
                  className={COLUMN_BUTTON}
                  onClick={() => pos.setCustomerOpen(true)}
                >
                  <UserIcon aria-hidden />
                  {t('classic.customer')}
                </ClassicButton>
              )}
            </>
          }
          footer={
            <ClassicButton
              tone="cash"
              className="min-h-20 flex-[1.8] flex-col gap-1 text-3xl max-lg:hidden [&_svg]:size-7! xl:[&_svg]:size-9! [@media(max-height:800px)]:min-h-14 [@media(max-height:800px)]:flex-row [@media(max-height:800px)]:gap-2 [@media(max-height:800px)]:text-2xl [@media(max-height:800px)]:[&_svg]:size-7!"
              disabled={!cart.payable || sale.saving}
              aria-disabled={cart.kitchenFirst || undefined}
              onClick={pay}
            >
              <BanknoteIcon aria-hidden />
              <span className="flex flex-col items-center">
                {t('classic.cash')}
                {kitchenNote}
              </span>
            </ClassicButton>
          }
        >
          {canPhoneOrder && (
            <ClassicButton
              tone="phone"
              // Two-line label (A-383): on tall screens the icon sits above it like the other
              // buttons, so give it the height for icon + 2 lines and keep the lines close.
              className={cn(
                COLUMN_BUTTON,
                'leading-tight xl:[@media(min-height:801px)]:min-h-24 xl:[@media(min-height:801px)]:shrink-0 xl:[@media(min-height:801px)]:gap-0.5 xl:[@media(min-height:801px)]:[&_svg]:size-5',
              )}
              disabled={sale.saving || sale.restaurantBusy || leaving}
              // A saved order already has its name: one press saves the new items, sends just
              // those to the kitchen and holds it again (A-335). A new sale asks who it's for.
              onClick={() => (cart.order ? void saveAndLeave() : setPhoneOpen(true))}
            >
              <PhoneIcon aria-hidden />
              {t('classic.addToPhoneOrder')}
            </ClassicButton>
          )}
          {/* Dine-in only (A-336): a takeaway / delivery saves with Phone Order or Add to Phone Order.
              A saved dine-in order offers it only with something new; one opened just to look at
              is already on its table. Eating in after all: tap Dine-in, which picks the table. */}
          {dineIn && (isNewSale || (!!cart.order && (cart.edited || cart.unsent > 0))) && (
            <ClassicButton
              tone="table"
              className={COLUMN_BUTTON}
              disabled={sale.saving || sale.restaurantBusy || cart.lines.length === 0}
              onClick={addToTable}
            >
              <UtensilsIcon aria-hidden />
              {t('classic.addToTable')}
            </ClassicButton>
          )}
          {/* The guests ask for the bill before paying (REST-007), printed straight away. */}
          {showShortBill && (
            <ClassicButton
              tone="plain"
              className={COLUMN_BUTTON}
              disabled={sale.saving || sale.restaurantBusy}
              onClick={shortBill}
            >
              <ReceiptTextIcon aria-hidden />
              {t('classic.shortBill')}
            </ClassicButton>
          )}
          {pendingNew && (
            <ClassicButton
              tone="plain"
              className={COLUMN_BUTTON}
              disabled={sale.saving || leaving}
              onClick={clearNew}
            >
              <Undo2Icon aria-hidden />
              {t('classic.clearNew')}
            </ClassicButton>
          )}
        </ClassicPosColumn>
      }
    >
      <Screen
        id={cart.restaurant ? 'REST-002' : 'POS-001'}
        title={title}
        // Wide: rail | tiles | bill. Portrait tablet: categories as a row above the tiles, bill
        // beside them. Phone: categories row + tiles only (the bill is in a bottom sheet).
        className="grid h-full grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-2 p-2 md:grid-cols-[minmax(0,1fr)_minmax(16.5rem,19rem)] lg:grid-cols-[6.75rem_minmax(0,1fr)_minmax(15rem,17rem)] lg:grid-rows-1 xl:grid-cols-[9rem_minmax(0,1fr)_minmax(20rem,24rem)]"
      >
        {/* 1 · Category column */}
        <nav
          aria-label={t('classic.categories')}
          className="col-start-1 row-start-1 flex min-h-0 gap-1.5 overflow-x-auto rounded-md bg-classic-rail p-1.5 lg:flex-col lg:overflow-x-visible lg:overflow-y-auto"
        >
          {roots.map((c) => (
            <ClassicButton
              key={c.id}
              tone="dark"
              selected={c.id === root?.id}
              aria-current={c.id === root?.id ? 'true' : undefined}
              // Share the rail's height so every category is on screen (scrolls only past ~12),
              // but about 48px at most (two lines of name), so a short menu isn't stretched.
              className="min-h-[2.7rem] shrink-0 justify-start border-l-8 px-3 text-left text-base lg:max-h-[2.7rem] lg:flex-1 lg:shrink lg:basis-0 lg:px-2"
              style={{ borderLeftColor: strengthOf(c.color, pad.tileColours) }}
              onClick={() => openRoot(c.id)}
            >
              {c.imageUrl && (
                <img
                  src={c.imageUrl}
                  alt=""
                  aria-hidden
                  className="size-8 shrink-0 rounded object-cover"
                  draggable={false}
                />
              )}
              <span className="line-clamp-2 min-w-0 flex-1 text-center text-sm leading-tight break-words max-lg:whitespace-nowrap xl:text-base">
                {c.name}
              </span>
            </ClassicButton>
          ))}
        </nav>

        {/* 2 · Item tiles */}
        <section
          aria-label={t('classic.items')}
          className="col-start-1 row-start-2 flex min-h-0 flex-col gap-2 lg:col-start-2 lg:row-start-1"
        >
          {subcategories.length > 0 && (
            <div
              role="group"
              aria-label={t('classic.subcategoriesOf', { name: root?.name })}
              className="flex shrink-0 gap-1.5 overflow-x-auto pb-0.5"
            >
              {chips.map((c) => {
                const on = c.id === filter?.id;
                return (
                  <ClassicButton
                    key={c.id}
                    tone={on ? 'subcategory' : 'plain'}
                    aria-pressed={on}
                    className="min-h-11 shrink-0 border-b-4 px-3 text-base"
                    style={{ borderBottomColor: strengthOf(c.color, pad.tileColours) }}
                    onClick={() => setSubcategory(c.id)}
                  >
                    {c.imageUrl && (
                      <img
                        src={c.imageUrl}
                        alt=""
                        aria-hidden
                        className="size-7 rounded object-cover"
                        draggable={false}
                      />
                    )}
                    {c.name}
                  </ClassicButton>
                );
              })}
            </div>
          )}
          <div ref={gridRef} className="min-h-0 flex-1">
            {pad.isPending ? (
              <Skeleton className="h-full rounded-md" />
            ) : pad.error ? (
              <QueryError error={pad.error} onRetry={pad.refetch} />
            ) : (
              <PagedTileGrid
                className="h-full"
                items={items}
                pageSize={tiles.columns * tiles.rows}
                columns={tiles.columns}
                resetKey={scopeId}
                getKey={(item) => item.product.productId}
                previousLabel={t('classic.previousPage')}
                nextLabel={t('classic.nextPage')}
                empty={
                  <p className="text-center text-3xl font-black text-muted-foreground">
                    {t('classic.noItems')}
                  </p>
                }
                renderItem={({ product, category }, index) => (
                  <ClassicItemTile
                    enterDelay={Math.min((index % (tiles.columns * tiles.rows)) * 15, 240)}
                    product={product}
                    name={nameOf(product)}
                    color={pad.model?.colorOf(product.productId, category) ?? category.color}
                    inCart={cart.quantities[product.productId] ?? 0}
                    onBill={!pad.tapAddsMore && (cart.quantities[product.productId] ?? 0) > 0}
                    selected={selected?.productId === product.productId}
                    shade={pad.tileShade}
                    colours={pad.tileColours}
                    stockRule={stockRule}
                    onAdd={addTile}
                  />
                )}
              />
            )}
          </div>
          {phone && (
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                className="flex min-h-14 min-w-0 flex-1 items-center justify-between gap-2 rounded-md border bg-card px-3 text-left shadow-xs focus-ring active:bg-muted"
                onClick={() => setBillOpen(true)}
              >
                <span className="min-w-0">
                  <span className="block text-xs text-muted-foreground">
                    {t('classic.totalItems', { count: itemCount })}
                  </span>
                  <span className="block truncate text-xl font-black text-classic-total tabular">
                    {formatMoney(cart.totals?.total ?? { amount: 0, currency: 'LKR' }, locale)}
                  </span>
                </span>
                <ChevronUpIcon className="size-6 shrink-0" aria-hidden />
                <span className="sr-only">{t('sale')}</span>
              </button>
              <ClassicButton
                tone="cash"
                className="min-h-14 px-5 text-2xl"
                disabled={!cart.payable || sale.saving}
                onClick={pay}
              >
                {t('classic.cash')}
              </ClassicButton>
            </div>
          )}
        </section>

        {/* 3 · Bill + numpad (phones: in the bottom sheet) */}
        {!phone && billSection}
      </Screen>

      <ClassicCashPayment
        open={pos.payOpen}
        onOpenChange={pos.setPayOpen}
        cart={cart}
        sale={sale}
        onPrint={(order, parts) => {
          leaveAfterPrint.current = true;
          pos.setReceipt({
            orderId: order.id,
            direct: parts,
            newForKitchen: newForKitchen.current,
          });
        }}
      />
      {phone && (
        <Sheet open={billOpen} onOpenChange={setBillOpen}>
          <SheetContent
            side="bottom"
            closeLabel={t('closeSale')}
            className="flex h-[92dvh] flex-col gap-2 p-2 pt-10"
            aria-describedby={undefined}
          >
            <SheetTitle className="sr-only">{t('sale')}</SheetTitle>
            <div className="min-h-0 flex-1">{billSection}</div>
            <ClassicButton
              tone="cash"
              className="min-h-14 shrink-0 text-2xl"
              disabled={!cart.payable || sale.saving}
              onClick={pay}
            >
              {t('classic.cash')}
            </ClassicButton>
          </SheetContent>
        </Sheet>
      )}
      <PosDialogs pos={pos} />
      {kotPrinter.printCopy}
      {pos.sale.kitchenPrintCopy}
      <PhoneOrderDialog
        open={phoneOpen}
        onOpenChange={setPhoneOpen}
        initialCustomer={cart.customer}
        summary={{
          lines: cart.lines.map((l) => ({
            key: l.lineId,
            name: nameOf(l.product ?? l.snapshot),
            quantity: l.quantity,
            amount: formatAmount(l.itemTotal.amount, locale),
          })),
          total: cart.totals ? formatMoney(cart.totals.total, locale) : '',
          kitchenUnits: cart.unsent,
        }}
        onConfirm={(order) => void phoneOrder(order)}
        busy={sale.saving || sale.restaurantBusy}
        resetKey={phoneDraft}
      />
      <ConfirmDialog
        open={!!leaveTo}
        onOpenChange={(o) => !o && setLeaveTo(null)}
        title={
          cart.order
            ? t('classic.leaveUnsaved.titleSaved', {
                count: unsavedUnits,
                name: cart.table?.name ?? cart.order.number,
              })
            : t('classic.leaveUnsaved.titleNew', { count: unsavedUnits })
        }
        description={
          <>
            {/* Seen at a glance, like "Already in the kitchen" (A-364). */}
            <span
              role="status"
              className="mb-3 flex w-full items-center gap-3 rounded-xl bg-status-warning/25 px-4 py-3 text-lg font-bold text-destructive"
            >
              <TriangleAlertIcon aria-hidden className="size-7 shrink-0" />
              {t('classic.notSaved')}
            </span>
            <span className="block">{unsavedLines.join(', ')}</span>
          </>
        }
        confirmLabel={saveButtonName}
        cancelLabel={t('classic.leave.stay')}
        extraAction={{
          label: t('classic.leaveUnsaved.clearItems'),
          destructive: true,
          onClick: () => void leaveClear(),
        }}
        onConfirm={leaveSave}
      />
      <ConfirmDialog
        open={!!emptyLeave}
        onOpenChange={(o) => !o && setEmptyLeave(null)}
        title={t('emptyOrder.title', { number: cart.order?.number ?? '' })}
        description={
          cart.table
            ? t('emptyOrder.descriptionTable', { table: cart.table.name })
            : t('emptyOrder.description')
        }
        confirmLabel={t('emptyOrder.cancel')}
        destructive
        cancelLabel={t('classic.leave.stay')}
        extraAction={{ label: t('emptyOrder.keep'), onClick: emptyKeep }}
        loading={sale.saving}
        onConfirm={() => void emptyCancel()}
      />
      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title={t('clearTitle')}
        description={t('clearDescription', {
          count: cart.lines.reduce((n, l) => n + l.quantity, 0),
        })}
        confirmLabel={t('classic.clearSale')}
        cancelLabel={t('common:actions.cancel')}
        destructive
        onConfirm={() => void sale.cancelSale().then(() => setConfirmCancel(false))}
      />
    </ClassicFrame>
  );
}

/**
 * The bill's total, right under the items and above CASH, where the cashier is already looking.
 * Discounts, charges and tax get their own small lines only when the bill has them.
 */
function BillTotal({
  totals,
  itemCount,
  locale,
  onDiscount,
}: {
  totals: OrderTotals | null;
  itemCount: number;
  locale: string;
  onDiscount?: () => void;
}) {
  const { t } = useTranslation('pos');
  const settings = usePosSettings();
  const zero = { amount: 0, currency: totals?.total.currency ?? 'LKR' };
  const charges = totals
    ? totals.serviceCharge.amount + totals.charges.reduce((n, c) => n + c.amount.amount, 0)
    : 0;
  const rows = totals
    ? [
        { key: 'discount', label: t('classic.discount'), amount: -totals.discountTotal.amount },
        { key: 'charges', label: t('classic.charges'), amount: charges },
        { key: 'tax', label: settings.data?.taxLabel ?? 'Tax', amount: totals.tax.amount },
      ].filter((r) => r.amount !== 0)
    : [];

  return (
    <div className="shrink-0 rounded-md bg-muted px-3 py-1">
      {rows.length > 0 && totals && (
        <dl className="border-b border-foreground/15 pb-0.5 text-xs tabular">
          {[{ key: 'subtotal', label: t('subtotal'), amount: totals.subtotal.amount }, ...rows].map(
            (r) => (
              <div key={r.key} className="flex justify-between gap-2">
                <dt>
                  {r.key === 'discount' && onDiscount ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 font-semibold text-primary underline underline-offset-2 focus-ring"
                      aria-label={t('classic.discountsOpen')}
                      onClick={onDiscount}
                    >
                      {r.label}
                      <PencilIcon aria-hidden className="size-3" />
                    </button>
                  ) : (
                    r.label
                  )}
                </dt>
                <dd>{formatMoney({ ...zero, amount: r.amount }, locale)}</dd>
              </div>
            ),
          )}
        </dl>
      )}
      <div className="flex items-baseline justify-between gap-2">
        <span className="flex flex-col leading-tight">
          <span className="text-base font-black xl:text-lg">{t('classic.total')}</span>
          <span className="text-xs text-muted-foreground">{t('items', { count: itemCount })}</span>
        </span>
        <output
          aria-live="polite"
          className="truncate text-2xl leading-tight font-black text-classic-total tabular xl:text-3xl"
        >
          {/* The live region stays put; only the amount re-mounts, so each change pops. */}
          <span
            key={totals?.total.amount ?? 0}
            className="inline-block motion-safe:animate-in motion-safe:duration-200 motion-safe:zoom-in-90 motion-safe:fade-in"
          >
            {formatMoney(totals?.total ?? zero, locale)}
          </span>
        </output>
      </div>
    </div>
  );
}

/** Round − / + stepper on the selected bill line (40px: still a comfortable touch target). */
const STEP =
  'flex size-9 items-center justify-center rounded-full border border-foreground/20 bg-card text-foreground shadow-xs focus-ring active:scale-95 disabled:opacity-40 xl:size-10 [&_svg]:size-5';

/** A bill amount without the currency code (the TOTAL shows it once), e.g. "1,150.00". */
function formatAmount(minor: number, locale: string) {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}
