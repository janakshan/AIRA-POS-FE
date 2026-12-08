import type { Kot, Order, WaitLimit, WaitTimes } from '@rbp/types';
import {
  ClassicButton,
  ConfirmDialog,
  PagedTileGrid,
  ResponsiveDialog,
  SearchInput,
  Skeleton,
  type TileSection,
  toast,
} from '@rbp/ui';
import { cn, formatElapsed, formatMoney, multiplyMoney, unspacedDigits } from '@rbp/utils';
import {
  ArrowRightIcon,
  BanknoteIcon,
  CheckCircle2Icon,
  ChefHatIcon,
  PackageIcon,
  ArmchairIcon,
  ChevronLeftIcon,
  Loader2Icon,
  ChevronRightIcon,
  ClockIcon,
  PauseCircleIcon,
  MapPinIcon,
  PencilLineIcon,
  PhoneIcon,
  PrinterIcon,
  ReceiptIcon,
  ReceiptTextIcon,
  UserIcon,
  UtensilsIcon,
  Trash2Icon,
  WrenchIcon,
} from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { localeFor } from '@/app/i18n';
import { QueryError } from '@/components/query-error';
import { useAppTouchTyping } from '@/lib/touch-typing';
import { Screen } from '@/components/screen';
import { useErrorMessage } from '@/components/use-error-message';
import { useLocalizedName } from '@/features/catalog/lib/localized-name';
import { useKotPrinter } from '@/features/kitchen/components/use-kot-printer';
import { useAccess } from '@/features/auth/hooks/use-access';
import { useKots } from '@/features/restaurant/api/queries';
import { useKitchenScreen } from '@/features/restaurant/hooks/use-kitchen-screen';
import { useWaitTimes } from '../lib/wait-times';
import { ClassicFrame } from '@/layouts/classic/classic-frame';
import { useMediaQuery } from '@/lib/use-media-query';
import { api } from '@/lib/api';
import { isApiError } from '@rbp/api-client';
import { ApprovalDialog } from '../components/approval-dialog';
import { useApprovalPromptStore } from '../store/approval-prompt-store';
import {
  useCancelOrder,
  useHoldBack,
  useOrder,
  useOrderDetails,
  useOrders,
  useResumeOrder,
} from '../api/orders';
import { usePosSettings } from '../api/queries';
import { useReleaseOrder } from '@/features/restaurant/api/queries';
import { ReceiptDialog, type ReceiptTarget } from '../components/receipt-dialog';
import { useCart } from '../hooks/use-cart';
import { useSaleActions } from '../hooks/use-sale-actions';
import { canPrintKots } from '@/features/kitchen/lib/printed-kots';

/**
 * Classic "Current Sales" (old frmBaskets): every open bill as a tile — purple for tables, amber
 * for parked sales (green stays for money), the open one in blue. Tap one to see the bill and
 * Continue or Cash Pay; the big green Next Customer starts a new sale. Every paid sale lands here.
 * Open orders with no table (a takeaway sent to the kitchen, a payment that didn't finish, a
 * resumed held sale left unpaid) are listed with the held ones, so no unpaid bill gets lost.
 */
export function CurrentSalesPage() {
  const { t, i18n } = useTranslation('pos');
  useMinuteTick();
  const locale = localeFor(i18n.language);
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const nameOf = useLocalizedName();
  const cart = useCart();
  const held = useOrders({ status: 'HELD', pageSize: 100 });
  const openOrders = useOrders({ status: 'OPEN', pageSize: 100 });
  const resume = useResumeOrder();
  // Short bill (old "Print Short Receipt"): printed straight away, no preview.
  const [shortBill, setShortBill] = useState<ReceiptTarget | null>(null);
  const phone = useMediaQuery('(max-width: 767.98px)');
  // Short tills (1366×768 with the browser bar): two rows of tiles, so a tile's four lines fit.
  const short = useMediaQuery('(max-height: 800px)');
  // From the Orders page's Open on till (A-376): /pos/current?open=<order> opens its bill here.
  const [params, setParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('open'));
  useEffect(() => {
    if (params.has('open')) setParams({}, { replace: true });
  }, [params, setParams]);

  const allOpen = openOrders.data?.items ?? [];
  const allTableOrders = cart.restaurant ? allOpen.filter((o) => o.table) : [];
  // Open but on no table: unpaid, so they wait here with the held sales until someone pays.
  const unpaidOrders = allOpen.filter((o) => !o.table);
  // Search (customer, table, order, item) narrows every group. A search that is exactly a table's
  // name ("t1") shows only that table's bills, not T10 or an item code containing it (A-388).
  const [query, setQuery] = useState('');
  const filtering = !!query.trim();
  const needle = query.trim().toLocaleLowerCase();
  // A phone number typed with spaces ("077 759 1206") finds a label saved without them (A-386).
  const plainNeedle = unspacedDigits(needle);
  const tableSearch = allTableOrders.some((o) => o.table?.name.toLocaleLowerCase() === needle);
  const matches = (o: Order) =>
    !needle ||
    [
      o.table?.name,
      o.number,
      o.holdLabel,
      o.holdLabel && unspacedDigits(o.holdLabel),
      o.customer?.name,
      o.customer?.phone,
      ...o.lines.flatMap((l) => [nameOf(l), l.name, l.code]),
    ].some((v) => {
      const text = v?.toLocaleLowerCase();
      return !!text && (text.includes(needle) || text.includes(plainNeedle));
    });
  // Tables in name order (T1, T2 … T10), as on the floor; a shared table's bills oldest first.
  const tableOrders = allTableOrders
    .filter((o) => (tableSearch ? o.table?.name.toLocaleLowerCase() === needle : matches(o)))
    .sort(
      (a, b) =>
        (a.table?.name ?? '').localeCompare(b.table?.name ?? '', undefined, { numeric: true }) ||
        a.createdAt.localeCompare(b.createdAt),
    );
  const waiting = tableSearch ? [] : [...unpaidOrders, ...(held.data?.items ?? [])];
  // A phone order is a held (or unpaid) sale whose food already went to the kitchen; a plain
  // hold has sent nothing (A-348). Lists may come without lines: read those orders in full.
  const details = useOrderDetails(waiting.filter((o) => o.lines.length === 0).map((o) => o.id));
  const full = (o: Order) => (o.lines.length ? o : (details.get(o.id) ?? o));
  const isPhone = (o: Order) => !o.table && full(o).lines.some((l) => l.sentQuantity > 0);
  // A-371: don't guess. On opening, phone orders and held sales wait until every one is sorted
  // (one "loading" row), so none shows as held and then jumps to Phone orders. After that, a new
  // one shows once it's known.
  const known = (o: Order) => !!o.table || !details.loading.has(o.id);
  const [sortedOnce, setSortedOnce] = useState(false);
  if (!sortedOnce && !held.isPending && details.loading.size === 0) setSortedOnce(true);
  const sorting = !sortedOnce && waiting.some((o) => !o.table);
  // Phone orders oldest first: the customer who has waited longest leads (A-350).
  const phoneOrders = waiting
    .filter((o) => sortedOnce && known(o))
    .filter(isPhone)
    .filter((o) => matches(full(o)))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const heldOrders = waiting
    .filter((o) => sortedOnce && known(o))
    .filter((o) => !isPhone(o))
    .filter((o) => matches(full(o)));
  const kindOf = (o: Order): Kind => (o.table ? 'tables' : isPhone(o) ? 'phone' : 'held');
  const clearFilters = () => setQuery('');
  // Tables, phone orders and held sales are separate groups, like categories: chips filter,
  // headings divide (A-348).
  const groups = [
    {
      key: 'tables',
      orders: tableOrders,
      label: t('classic.tables'),
      color: 'var(--classic-table)',
    },
    {
      key: 'phone',
      orders: phoneOrders,
      label: t('classic.phoneOrders'),
      color: 'var(--classic-parked)',
    },
    { key: 'held', orders: heldOrders, label: t('classic.parked'), color: 'var(--classic-held)' },
  ] as const;
  const filled = groups.filter((g) => g.orders.length > 0);
  const [group, setGroup] = useState<Group>('all');
  const grouped = filled.length > 1;
  const shown: Group = grouped && filled.some((g) => g.key === group) ? group : 'all';
  const orders: Order[] = filled.flatMap((g) =>
    shown === 'all' || shown === g.key ? g.orders : [],
  );
  const sectionOf = (o: Order): TileSection | null => {
    if (!grouped || shown !== 'all') return null;
    const g = groups.find((x) => x.key === kindOf(o));
    return g ? { key: g.key, label: g.label, color: g.color } : null;
  };
  // The bill shows only for a tapped sale; until then the tiles take the whole width.
  const selected = selectedId ? orders.find((o) => o.id === selectedId) : undefined;
  // Only a sale with changes holds the till: an untouched resumed order is simply let go.
  const draftBusy = cart.edited;
  // An unchanged saved bill with no table, still open on the server: not paid. Moving on asks
  // Pay now / Pay later first, so the money isn't taken without the sale being closed.
  // A held sale opened here and left unchanged just goes back on hold, so it doesn't ask.
  const unpaidHere =
    !draftBusy &&
    !!cart.order &&
    !cart.backToHold &&
    !cart.table &&
    allOpen.some((o) => o.id === cart.order?.id);
  const fmt = (o: Order) => formatMoney(o.totals.total, locale);

  // Unfiltered, so clearing a search doesn't make every tile "arrive".
  const arrived = useArrived([...allOpen, ...(held.data?.items ?? [])], !held.isPending);
  const pageSize = phone ? 4 : short ? 12 : 18;

  const sale = useSaleActions(cart);
  const kotPrinter = useKotPrinter();
  const waitTimes = useWaitTimes();
  // With a kitchen screen the tiles show where the food is (A-390); polled like the board.
  const kitchenScreen = useKitchenScreen();
  const access = useAccess();
  const canViewKots = canPrintKots(access.can);
  const kots = useKots({}, kitchenScreen && canViewKots);
  /**
   * Print KOT on a bill with food at the kitchen (A-408): its kitchen tickets, e.g. after Skip at
   * Add to Table. A ticket printed before says COPY, so the kitchen doesn't cook it twice.
   */
  const canPrintKot = canViewKots && access.hasFeature('KOT');
  const [printingKot, setPrintingKot] = useState(false);
  const printKots = async (order: Order) => {
    setPrintingKot(true);
    try {
      const tickets = (await api.kots.list({ orderId: order.id, includeCompleted: true })).filter(
        (k) => k.orderId === order.id && k.kind === 'SEND',
      );
      if (!tickets.length) toast.info(t('kot.noneForOrder'));
      kotPrinter.print(tickets, order.table ? null : (labelOf(order) ?? null));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPrintingKot(false);
    }
  };
  const kitchenOf = kitchenStatusByOrder(kitchenScreen ? kots.data : undefined);
  const release = useReleaseOrder();
  const holdBack = useHoldBack();
  /**
   * Free the till of its saved order as the server has it: a held sale goes back on hold (same
   * label, back on Current Sales as held); anything else is released and stays open.
   */
  const letGo = (order: { id: string }) =>
    (cart.backToHold ? holdBack : release).mutateAsync(order.id).catch(() => undefined);
  // Opening another sale while one is open on the till: ask Leave or Park first.
  // `order: null`: Next Customer (only asked for an unpaid bill).
  const [pending, setPending] = useState<{ order: Order | null; pay: boolean } | null>(null);
  const [leaving, setLeaving] = useState(false);

  const load = (order: Order, pay: boolean) =>
    resume.mutate(order.id, {
      onSuccess: (loaded) => {
        cart.loadOrder(loaded, order.status === 'HELD');
        navigate(pay ? '/pos?pay=1' : '/pos');
      },
      onError: (e) => toast.error(errorMessage(e)),
    });

  /** Let go of a resumed order nobody changed: it stays as saved, back in the list. */
  const releaseUntouched = async () => {
    if (!cart.order || cart.edited) return;
    await letGo(cart.order);
    cart.clear();
  };

  const open = async (order: Order, pay: boolean) => {
    if (draftBusy) return setPending({ order, pay });
    if (unpaidHere && cart.order?.id !== order.id) return setPending({ order, pay });
    if (cart.order?.id !== order.id) await releaseUntouched();
    load(order, pay);
  };

  const nextCustomer = async () => {
    if (unpaidHere) return setPending({ order: null, pay: false });
    await releaseUntouched();
    navigate('/pos');
  };

  /** Park: keep the open sale (back on its table, or held) so it shows here, then open. */
  const parkAndOpen = async () => {
    if (!pending) return;
    setLeaving(true);
    try {
      let kept: boolean;
      if (cart.table) {
        const sent = cart.unsent > 0;
        const kots = sent ? await sale.sendToKitchen() : [];
        kept = kots !== null;
        // No kitchen screen (A-389): the new items' KOT prints here, as Add to Table would.
        if (kots?.length) kotPrinter.printAtTill(kots, null);
        if (kept) kept = await sale.leaveTable({ justSaved: sent });
      } else {
        try {
          const order = await sale.saveOrder('HELD');
          cart.clear();
          toast.success(t('hold.held', { number: order.number }));
          kept = true;
        } catch (e) {
          toast.error(errorMessage(e));
          kept = false;
        }
      }
      if (kept && pending.order) load(pending.order, pending.pay);
    } finally {
      setLeaving(false);
      setPending(null);
    }
  };

  /** Leave: drop what's open on this till. A saved order stays as last saved. */
  const leaveAndOpen = async () => {
    if (!pending) return;
    setLeaving(true);
    try {
      if (cart.order) {
        await letGo(cart.order);
        cart.clear();
      } else if (!(await sale.cancelSale())) {
        return;
      }
      if (pending.order) load(pending.order, pending.pay);
    } finally {
      setLeaving(false);
      setPending(null);
    }
  };

  /** Pay later: let the bill go; it stays open and waits on this screen with the held sales. */
  const payLater = async () => {
    if (!pending || !cart.order) return;
    setLeaving(true);
    try {
      await release.mutateAsync(cart.order.id).catch(() => undefined);
      cart.clear();
      if (pending.order) load(pending.order, pending.pay);
      else navigate('/pos');
    } finally {
      setLeaving(false);
      setPending(null);
    }
  };

  /**
   * Cancel Order from the bill popup (A-352), without opening it on the till: the same steps as
   * Cancel Sale (what happens to food the kitchen has, then PIN and reason), then it's gone.
   */
  const cancelOrder = useCancelOrder();
  const askApproval = useApprovalPromptStore((s) => s.ask);
  const [cancelling, setCancelling] = useState(false);
  const cancelFromHere = async (listed: Order) => {
    setCancelling(true);
    try {
      const order = listed.lines.length ? listed : await api.orders.get(listed.id);
      const { number } = order;
      // Every item already removed, each with its own PIN (A-384): no second approval.
      // A server without A-384 still wants the approval: the usual steps below then.
      if (isEmpty(order)) {
        const done = await cancelOrder.mutateAsync({ id: order.id, body: {} }).then(
          () => true,
          (e: unknown) => {
            if (isApiError(e) && e.code === 'VALIDATION_FAILED') return false;
            throw e;
          },
        );
        if (done) {
          if (cart.order?.id === order.id) cart.clear();
          setSelectedId(null);
          toast.success(t('emptyOrder.cancelled', { number }));
          return;
        }
      }
      const inKitchen = order.lines.reduce((n, l) => n + Math.min(l.sentQuantity, l.quantity), 0);
      const approved = await askApproval({
        action: 'pos.order.cancel',
        title: t('approval.cancelTitle', { number }),
        ...(inKitchen > 0
          ? { kitchen: { name: number, quantity: inKitchen, scope: 'order' as const } }
          : {}),
      });
      if (!approved) return;
      // The food: what happens to it, and who ate it when staff did.
      const { verification, ...food } = approved;
      await cancelOrder.mutateAsync({
        id: order.id,
        body: { verification, ...food },
      });
      // It may be the bill this till still holds: let it go too.
      if (cart.order?.id === order.id) cart.clear();
      setSelectedId(null);
      toast.success(t('cancelSale.done', { number }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setCancelling(false);
    }
  };

  const renderTile = (o: Order, index: number) => {
    const isSelected = o.id === selected?.id;
    const since = o.heldAt ?? o.createdAt;
    const kind = kindOf(o);
    const wait = waitLevel(clockOf(kind, kitchenScreen), since, waitTimes);
    const food = kitchenOf.get(o.id);
    const kitchen = food?.status;
    const band = tileBand({ kind, wait, food, kitchenScreen, limits: waitTimes });
    return (
      <ClassicButton
        tone={o.table ? 'table' : isPhone(o) ? 'parked' : 'held'}
        aria-pressed={isSelected}
        className={cn(
          'relative h-full max-h-40 min-h-0 w-full flex-col gap-0.5 rounded-xl py-1.5 [@media(max-height:700px)]:gap-0 [@media(max-height:700px)]:py-1',
          // Tiles fade in one after another (page, filter, search); selection eases.
          'transition-[background-color,color,box-shadow,transform,filter] duration-200 motion-safe:animate-in motion-safe:duration-200 motion-safe:fill-mode-both motion-safe:zoom-in-95 motion-safe:fade-in',
          isSelected &&
            'bg-classic-tile-selected text-classic-tile-selected-fg shadow-lg ring-2 ring-classic-tile-selected ring-offset-2 ring-offset-background motion-safe:-translate-y-0.5',
          arrived.has(o.id) && 'motion-safe:animate-[tile-arrive_1.2s_ease-out]',
          // Room for the waiting banner across the top (A-372).
          band && 'overflow-hidden pt-5',
        )}
        style={{ animationDelay: `${Math.min((index % pageSize) * 25, 250)}ms` }}
        // Tapping the open bill's tile again closes it.
        onClick={() => setSelectedId(isSelected ? null : o.id)}
      >
        {/* Read first, then the tile's name. */}
        {band && <WaitBand band={band} />}
        {band && ' '}
        {isSelected && (
          <CheckCircle2Icon
            aria-hidden
            className={cn(
              'absolute right-1.5 size-5! motion-safe:animate-in motion-safe:duration-200 motion-safe:zoom-in-50 motion-safe:fade-in',
              band ? 'top-6' : 'top-1.5',
            )}
          />
        )}
        <span className="flex max-w-full items-center gap-1.5 truncate text-base sm:text-xl sm:[@media(max-height:700px)]:text-lg">
          {o.table ? (
            <UtensilsIcon aria-hidden className="size-4! opacity-80" />
          ) : isPhone(o) ? (
            <PhoneIcon aria-hidden className="size-4! opacity-80" />
          ) : o.status === 'OPEN' ? (
            <ChefHatIcon aria-hidden className="size-4! opacity-80" />
          ) : (
            <PauseCircleIcon aria-hidden className="size-4! opacity-80" />
          )}
          <span className="truncate">{o.table?.name ?? labelOf(o) ?? o.number}</span>
        </span>
        {/* The order number under a table or label (A-347), and the customer when
                        the title doesn't already say it (a table can carry several bills). */}
        {(o.table || o.holdLabel) && (
          // Always shown, strip or not: it's what matches the KOT (A-387).
          <span className="max-w-full truncate text-sm font-medium opacity-80">
            {[
              o.number,
              o.customer?.name && o.customer.name !== o.holdLabel ? o.customer.name : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        )}
        <span className="text-lg font-black tabular sm:text-2xl sm:[@media(max-height:700px)]:text-xl">
          {fmt(o)}
        </span>
        <span className="text-sm font-medium">
          {/* Every item removed (A-384): flagged, so nobody tries to take money for it. */}
          {isEmpty(o) ? (
            <span className="mr-1 rounded-full bg-destructive px-2 py-0.5 text-xs font-bold text-destructive-foreground uppercase">
              {t('emptyOrder.badge')}
            </span>
          ) : kitchen ? (
            // Kitchen screen (A-390): where the food is, in place of the item count. Short
            // screens with a strip drop it like the count (A-387): the strip already says it.
            <span
              className={cn(
                'mr-1 inline-flex items-center gap-1 rounded-full bg-black/15 px-2 py-0.5 text-xs font-bold uppercase',
                band && '[@media(max-height:820px)]:hidden',
              )}
            >
              <ChefHatIcon aria-hidden className="size-3!" />
              {t(`classic.kitchenStatus.${kitchen}`)}
            </span>
          ) : (
            <span
              className={cn(
                'opacity-80',
                // Short screens: the waiting strip takes a line, so the count goes, not the
                // order number (A-387).
                band && '[@media(max-height:820px)]:hidden',
              )}
            >
              {t('items', { count: itemCount(o) })} ·{' '}
            </span>
          )}
          {/* Waited too long: the time in a red pill, blinking with the strip above (A-385). */}
          <span
            className={cn(
              band?.tone === 'red'
                ? 'rounded-full bg-destructive px-1.5 font-bold text-white motion-safe:animate-[late-fade_1.4s_ease-in-out_infinite]'
                : 'opacity-80',
            )}
          >
            {formatElapsed(since)}
          </span>
        </span>
      </ClassicButton>
    );
  };
  // Touch tills: an ABC keyboard docked at the bottom for the search (A-356).
  const searchTouch = useAppTouchTyping({ value: query, onChange: setQuery, docked: true });

  const openName = cart.table?.name ?? cart.order?.number;
  const openAmount = formatMoney(cart.totals?.total ?? { amount: 0, currency: 'LKR' }, locale);

  const error = held.error ?? openOrders.error;

  return (
    // No action column here: Next Customer is New Sale, and Tools sits on the toolbar.
    <ClassicFrame title={t('classic.currentSales')}>
      <Screen
        id="POS-010"
        title={t('classic.currentSales')}
        // The tapped bill opens in a popup over the tiles (A-351), so the rows keep their width.
        className="grid h-full gap-2 p-2"
      >
        <div className="flex min-h-0 flex-col gap-2">
          {(draftBusy || unpaidHere) && (
            <div
              role="status"
              className="flex items-center justify-between gap-3 rounded-md bg-status-warning/15 py-1.5 pr-1.5 pl-3 text-base font-medium"
            >
              {unpaidHere
                ? t('classic.unpaid.banner', { number: cart.order?.number })
                : t('classic.leave.banner')}
              <ClassicButton
                tone="plain"
                className="min-h-11 shrink-0 text-base"
                onClick={() => navigate('/pos')}
              >
                {t('classic.backToSale')}
              </ClassicButton>
            </div>
          )}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <SearchInput
              value={query}
              onValueChange={setQuery}
              {...searchTouch.fieldProps}
              placeholder={t('classic.searchSales')}
              aria-label={t('classic.searchSales')}
              clearLabel={t('classic.clearFilters')}
              className="min-w-48 flex-1 [&_input]:h-12 [&_input]:text-base"
            />
            <ClassicButton
              tone="tools"
              className="min-h-12 px-4 text-base [&_svg]:size-5"
              onClick={() => navigate('/pos/tools')}
            >
              <WrenchIcon aria-hidden /> {t('classic.tools')}
            </ClassicButton>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 empty:hidden">
            {grouped && (
              <div role="group" aria-label={t('classic.currentSales')} className="flex gap-1.5">
                {(
                  [
                    ['all', t('classic.all'), filled.reduce((n, g) => n + g.orders.length, 0)],
                    ...filled.map((g) => [g.key, g.label, g.orders.length] as const),
                  ] as const
                ).map(([key, label, count]) => (
                  <ClassicButton
                    key={key}
                    tone={shown === key ? 'subcategory' : 'plain'}
                    aria-pressed={shown === key}
                    className="min-h-11 px-3 text-base"
                    onClick={() => setGroup(key)}
                  >
                    {label}
                    <span
                      key={count}
                      className="rounded-full bg-foreground/10 px-2 text-sm tabular motion-safe:animate-in motion-safe:duration-200 motion-safe:zoom-in-75"
                    >
                      {count}
                    </span>
                  </ClassicButton>
                ))}
              </div>
            )}
          </div>
          {held.isPending ? (
            <Skeleton className="flex-1 rounded-md" />
          ) : error ? (
            <QueryError
              error={error}
              onRetry={() => {
                void held.refetch();
                void openOrders.refetch();
              }}
            />
          ) : // All with several groups: one row per group, each paged on its own (A-349).
          (grouped || sorting) && shown === 'all' ? (
            <GroupLanes
              groups={filled}
              loadingLabel={sorting ? t('classic.sortingWaiting') : undefined}
              columns={phone ? 2 : 6}
              resetKey={needle}
              renderTile={renderTile}
            />
          ) : (
            <PagedTileGrid
              className="min-h-0 flex-1"
              items={orders}
              sectionOf={sectionOf}
              resetKey={`${shown}|${needle}`}
              pageSize={pageSize}
              columns={phone ? 2 : 6}
              getKey={(o) => o.id}
              previousLabel={t('classic.previousPage')}
              nextLabel={t('classic.nextPage')}
              empty={
                filtering ? (
                  <div className="flex flex-col items-center gap-3">
                    <p className="text-2xl font-bold text-muted-foreground">
                      {t('classic.noMatch')}
                    </p>
                    <ClassicButton tone="plain" className="min-h-12 px-6" onClick={clearFilters}>
                      {t('classic.clearFilters')}
                    </ClassicButton>
                  </div>
                ) : (
                  <p className="text-2xl font-bold text-muted-foreground">
                    {t('classic.noOpenSales')}
                  </p>
                )
              }
              renderItem={renderTile}
            />
          )}
          <ClassicButton
            tone="takeaway"
            className="group h-14 shrink-0 rounded-xl text-xl sm:h-20 sm:text-3xl sm:[&_svg]:size-8 sm:[@media(max-height:800px)]:h-14 sm:[@media(max-height:800px)]:text-2xl"
            disabled={release.isPending || holdBack.isPending}
            onClick={() => (draftBusy ? navigate('/pos') : void nextCustomer())}
          >
            {draftBusy ? t('classic.backToSale') : t('classic.nextCustomer')}
            <ArrowRightIcon
              aria-hidden
              className="transition-transform duration-200 group-hover:translate-x-1 group-active:translate-x-1.5"
            />
          </ClassicButton>
        </div>

        <ResponsiveDialog
          open={!!selected}
          onOpenChange={(o) => !o && setSelectedId(null)}
          size="lg"
          closeLabel={t('classic.close')}
          description={selected && <BillMeta order={selected} kind={kindOf(selected)} />}
          title={
            selected && (
              <span className="block truncate text-3xl font-black">
                {selected.table?.name ?? labelOf(selected) ?? selected.number}
              </span>
            )
          }
        >
          {selected && (
            <BillPanel
              // A new bill remounts the panel so its content cross-fades in.
              key={selected.id}
              order={selected}
              locale={locale}
              busy={
                resume.isPending ||
                release.isPending ||
                holdBack.isPending ||
                cancelling ||
                printingKot
              }
              onContinue={() => void open(selected, false)}
              onPay={() => void open(selected, true)}
              onCancel={() => void cancelFromHere(selected)}
              {...(selected.table
                ? { onShortBill: () => setShortBill({ orderId: selected.id, direct: 'bill' }) }
                : {})}
              {...(canPrintKot ? { onPrintKot: () => void printKots(selected) } : {})}
            />
          )}
        </ResponsiveDialog>
        {searchTouch.keyboard}
        <ReceiptDialog target={shortBill} onOpenChange={(o) => !o && setShortBill(null)} />
        {/* Cancel Order's "what happens to the food" question (A-352). */}
        <ApprovalDialog />
        {kotPrinter.printCopy}
        {sale.kitchenPrintCopy}
      </Screen>
      <ConfirmDialog
        open={!!pending && unpaidHere}
        onOpenChange={(o) => !o && setPending(null)}
        title={t('classic.unpaid.title', { number: cart.order?.number })}
        description={t('classic.unpaid.description')}
        cancelLabel={t('classic.leave.stay')}
        extraAction={{ label: t('classic.unpaid.later'), onClick: () => void payLater() }}
        confirmLabel={t('classic.unpaid.payNow')}
        loading={leaving}
        onConfirm={() => {
          setPending(null);
          navigate('/pos?pay=1');
        }}
      />
      <ConfirmDialog
        open={!!pending && !unpaidHere}
        onOpenChange={(o) => !o && setPending(null)}
        title={t('classic.leave.title')}
        description={
          cart.order
            ? t('classic.leave.saved', { name: openName, amount: openAmount })
            : t('classic.leave.unsaved', { count: cart.totals?.itemCount ?? 0, amount: openAmount })
        }
        cancelLabel={t('classic.leave.stay')}
        extraAction={{
          label: t('classic.leave.leave'),
          destructive: !cart.order,
          onClick: () => void leaveAndOpen(),
        }}
        confirmLabel={
          cart.table
            ? t('classic.leave.toTable', { table: cart.table.name })
            : t('classic.leave.park')
        }
        loading={leaving}
        onConfirm={() => void parkAndOpen()}
      />
    </ClassicFrame>
  );
}

/**
 * The tapped bill: a header with its table/parked tag and who/when, the lines, then a totals card
 * (subtotal, discounts, charges, tax only when present) so the total adds up on screen.
 */
/** The bill's kind: table, phone order, held, or not paid (A-331, A-348). */
function KindTag({ order, kind }: { order: Order; kind: Kind }) {
  const { t } = useTranslation('pos');
  return (
    <span
      className={cn(
        'flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-sm font-bold',
        kind === 'tables'
          ? 'bg-classic-table text-classic-table-fg'
          : kind === 'phone'
            ? 'bg-classic-parked text-classic-parked-fg'
            : 'bg-classic-held text-classic-held-fg',
      )}
    >
      {order.table ? (
        <UtensilsIcon aria-hidden className="size-3.5" />
      ) : kind === 'phone' && order.status !== 'OPEN' ? (
        <PhoneIcon aria-hidden className="size-3.5" />
      ) : order.status === 'OPEN' ? (
        <ChefHatIcon aria-hidden className="size-3.5" />
      ) : (
        <PauseCircleIcon aria-hidden className="size-3.5" />
      )}
      {order.table
        ? t('classic.tableTag')
        : order.status === 'OPEN'
          ? t('classic.unpaidTag')
          : kind === 'phone'
            ? t('classic.phoneOrderTag')
            : t('classic.parked')}
    </span>
  );
}

/** Under the bill's title: its kind, order number, who it's for (or rang it up), how long ago. */
function BillMeta({ order, kind }: { order: Order; kind: Kind }) {
  const { t } = useTranslation('pos');
  const since = order.heldAt ?? order.createdAt;
  const ago = formatElapsed(since);
  // How long it has waited: amber, then red (A-352, A-372).
  const late = waitLevel(clockOf(kind, useKitchenScreen()), since, useWaitTimes());
  const contact = [order.customer?.name, order.customer?.phone ?? order.delivery?.phone]
    .filter(Boolean)
    .join(' · ');
  return (
    <span className="flex flex-col gap-1">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground [&_svg]:size-3.5">
        <KindTag order={order} kind={kind} />
        <span className="flex items-center gap-1">
          <ReceiptIcon aria-hidden /> {order.number}
        </span>
        <span className="flex items-center gap-1">
          <UserIcon aria-hidden /> {order.createdBy}
        </span>
        <span
          className={cn(
            'flex items-center gap-1',
            late && 'rounded-full px-2 py-0.5 font-bold',
            late === 'amber' && 'bg-status-warning/25 text-foreground',
            late === 'red' &&
              'bg-destructive text-white motion-safe:animate-[late-pulse_2s_ease-in-out_infinite]',
          )}
        >
          <ClockIcon aria-hidden />{' '}
          {kind === 'phone' ? t('classic.waiting', { ago }) : t('classic.ago', { ago })}
        </span>
      </span>
      {/* Who it's for, and where a delivery goes. */}
      {(contact || order.delivery?.address) && (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-foreground [&_svg]:size-3.5">
          {contact && (
            <span className="flex items-center gap-1 font-semibold">
              <PhoneIcon aria-hidden /> {contact}
            </span>
          )}
          {order.delivery?.address && (
            <span className="flex items-center gap-1">
              <MapPinIcon aria-hidden /> {order.delivery.address}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

function BillPanel({
  order: listed,
  locale,
  busy,
  onContinue,
  onPay,
  onCancel,
  onShortBill,
  onPrintKot,
}: {
  order: Order;
  locale: string;
  busy: boolean;
  onContinue: () => void;
  onPay: () => void;
  /** Cancel the whole order: kitchen question, PIN and reason (A-352). */
  onCancel: () => void;
  /** Table bills: the unpaid "short bill" the table checks before paying (REST-007). */
  onShortBill?: () => void;
  /** Print the bill's kitchen tickets (again), A-408; shown once food is at the kitchen. */
  onPrintKot?: () => void;
}) {
  const { t } = useTranslation('pos');
  const nameOf = useLocalizedName();
  const settings = usePosSettings();
  // Order lists from the real API carry totals but no lines; load the full bill when they're missing.
  const full = useOrder(listed.lines.length === 0 ? listed.id : null);
  const order = full.data ?? listed;
  const { totals } = order;
  const money = (amount: number) =>
    formatMoney({ amount, currency: totals.total.currency }, locale);
  const charges =
    totals.serviceCharge.amount + totals.charges.reduce((n, c) => n + c.amount.amount, 0);
  const rows = [
    { key: 'discount', label: t('classic.discount'), amount: -totals.discountTotal.amount },
    { key: 'charges', label: t('classic.charges'), amount: charges },
    { key: 'tax', label: settings.data?.taxLabel ?? 'Tax', amount: totals.tax.amount },
  ].filter((r) => r.amount !== 0);
  const lines = order.lines.filter((l) => l.quantity > 0);
  // A-407: with parcels on the bill, every item says which part it's in.
  const hasParcels = lines.some((l) => l.serviceType === 'TAKEAWAY');
  // Every item removed (A-384): nothing to pay or print, only cancel it (or add items again).
  const empty = isEmpty(order);
  // Lists from the real API have no lines: the button waits for the full bill.
  const printKot = order.lines.some((l) => l.sentQuantity > 0) ? onPrintKot : undefined;
  return (
    <aside
      aria-label={t('classic.billOf', {
        name: order.table ? `${order.table.name} · ${order.number}` : order.number,
      })}
      className="flex min-h-0 flex-col"
    >
      {empty && (
        <p role="status" className="rounded-lg bg-status-warning/15 px-3 py-3 text-lg font-medium">
          {t('emptyOrder.hint')}
        </p>
      )}
      {/* As tall as its lines, scrolling only past about eight (A-352). */}
      <ul className="max-h-[min(26rem,45dvh)] divide-y divide-border/60 overflow-y-auto text-lg">
        {lines.map((l, i) => (
          <li
            key={l.id}
            className="flex items-start gap-3 py-2.5 motion-safe:animate-in motion-safe:duration-200 motion-safe:fill-mode-both motion-safe:fade-in motion-safe:slide-in-from-bottom-1"
            style={{ animationDelay: `${Math.min(i * 20, 200)}ms` }}
          >
            <span className="mt-0.5 min-w-8 shrink-0 rounded-md bg-muted px-1.5 text-center text-base font-bold tabular">
              {l.quantity}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="truncate font-medium">{nameOf(l)}</span>
                {/* Already with the kitchen. */}
                {l.sentQuantity > 0 && (
                  <span className="flex shrink-0 items-center gap-1 rounded-full bg-status-success/15 px-2 text-xs font-semibold text-status-success-fg">
                    <ChefHatIcon aria-hidden className="size-3.5" /> {t('classic.inKitchen')}
                  </span>
                )}
                {/* A-407: a takeaway item on the table's bill. */}
                {l.serviceType === 'TAKEAWAY' ? (
                  <span className="flex shrink-0 items-center gap-1 rounded-full border border-status-warning px-2 text-xs font-bold tracking-wide text-status-warning-fg uppercase">
                    <PackageIcon aria-hidden className="size-3.5" /> {t('parcel.badge')}
                  </span>
                ) : (
                  hasParcels && (
                    <span className="flex shrink-0 items-center gap-1 rounded-full border border-primary px-2 text-xs font-bold tracking-wide text-primary uppercase">
                      <ArmchairIcon aria-hidden className="size-3.5" /> {t('parcel.table')}
                    </span>
                  )
                )}
              </span>
              {l.quantity > 1 && (
                <span className="block text-sm text-muted-foreground tabular">
                  {t('classic.each', { price: formatMoney(l.unitPrice, locale) })}
                </span>
              )}
              {l.note && (
                <span className="block truncate text-sm text-muted-foreground italic">
                  {l.note}
                </span>
              )}
            </span>
            <span className="shrink-0 font-semibold tabular">
              {formatMoney(multiplyMoney(l.unitPrice, l.quantity), locale)}
            </span>
          </li>
        ))}
      </ul>

      <footer className="shrink-0 space-y-3 border-t pt-3">
        <div className="rounded-lg bg-muted/70 px-3 py-2">
          {rows.length > 0 && (
            <dl className="space-y-0.5 border-b border-foreground/10 pb-1.5 text-sm text-muted-foreground tabular">
              {[
                { key: 'subtotal', label: t('subtotal'), amount: totals.subtotal.amount },
                ...rows,
              ].map((r) => (
                <div key={r.key} className="flex justify-between gap-2">
                  <dt>{r.label}</dt>
                  <dd>{money(r.amount)}</dd>
                </div>
              ))}
            </dl>
          )}
          <p className="flex items-baseline justify-between gap-2 pt-1">
            <span className="flex flex-col leading-tight">
              <span className="text-xl font-bold">{t('total')}</span>
              <span className="text-sm text-muted-foreground">
                {t('items', { count: itemCount(order) })}
              </span>
            </span>
            <span className="truncate text-4xl font-black text-classic-total tabular motion-safe:animate-in motion-safe:duration-300 motion-safe:zoom-in-95 motion-safe:fade-in">
              {formatMoney(totals.total, locale)}
            </span>
          </p>
        </div>
        {empty ? (
          <div className="grid grid-cols-2 gap-2">
            <ClassicButton
              tone="cancel"
              className={cn(ACTION, 'h-20 text-2xl [&_svg]:size-7')}
              disabled={busy}
              onClick={onCancel}
              autoFocus
            >
              <Trash2Icon aria-hidden className={ICON_NUDGE} />
              <span className="truncate">{t('emptyOrder.cancel')}</span>
            </ClassicButton>
            <ClassicButton
              tone="current"
              className={cn(ACTION, 'h-20 border text-2xl [&_svg]:size-7')}
              disabled={busy}
              onClick={onContinue}
            >
              <PencilLineIcon aria-hidden className={ICON_NUDGE} />
              <span className="truncate">{t('classic.continueSale')}</span>
            </ClassicButton>
          </div>
        ) : (
          <div
            className={cn(
              'grid gap-2',
              // Two to four buttons above Cash Pay; four go in two rows.
              { 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-2' }[
                2 + Number(!!onShortBill) + Number(!!printKot)
              ],
            )}
          >
            {/* Red outline, far from Cash Pay: cancelling is never one slip away. */}
            <ClassicButton
              tone="plain"
              className={cn(ACTION, 'border-destructive text-destructive')}
              disabled={busy}
              onClick={onCancel}
            >
              <Trash2Icon aria-hidden className={ICON_NUDGE} />
              <span className="truncate">{t('classic.cancelOrder')}</span>
            </ClassicButton>
            {onShortBill && (
              <ClassicButton tone="plain" className={ACTION} disabled={busy} onClick={onShortBill}>
                <ReceiptTextIcon aria-hidden className={ICON_NUDGE} />
                <span className="truncate">{t('classic.shortBill')}</span>
              </ClassicButton>
            )}
            {printKot && (
              <ClassicButton tone="plain" className={ACTION} disabled={busy} onClick={printKot}>
                <PrinterIcon aria-hidden className={ICON_NUDGE} />
                <span className="truncate">{t('kot.printPrompt.print')}</span>
              </ClassicButton>
            )}
            <ClassicButton
              tone="current"
              className={cn(ACTION, 'border')}
              disabled={busy}
              onClick={onContinue}
            >
              <PencilLineIcon aria-hidden className={ICON_NUDGE} />
              <span className="truncate">{t('classic.continueSale')}</span>
            </ClassicButton>
            {/* The usual next step: the biggest button. */}
            <ClassicButton
              tone="cash"
              className={cn(ACTION, 'col-span-full', 'h-20 text-2xl [&_svg]:size-7')}
              disabled={busy}
              onClick={onPay}
              // Enter pays (focus starts here, so Enter never hits Cancel Order); Esc closes.
              autoFocus
            >
              <BanknoteIcon aria-hidden className={ICON_NUDGE} />
              <span className="truncate">{t('classic.cashPay')}</span>
            </ClassicButton>
          </div>
        )}
      </footer>
    </aside>
  );
}

/** Bill actions: one line each (long translations truncate rather than wrap). */
const ACTION =
  'group h-16 min-w-0 gap-1.5 rounded-lg px-2 text-lg whitespace-nowrap [&_svg]:size-5';

const ICON_NUDGE =
  'transition-transform duration-200 group-hover:-translate-y-0.5 group-active:scale-90';

/**
 * Ids that appeared since the last render (another till parked a bill or sent a table), for a
 * one-off glow. Nothing glows on the first load; each new id glows for about a second.
 */
function useArrived(orders: Order[], ready: boolean) {
  const seen = useRef<Set<string> | null>(null);
  const [arrived, setArrived] = useState<ReadonlySet<string>>(() => new Set());
  const ids = orders.map((o) => o.id).join(',');
  useEffect(() => {
    if (!ready) return;
    const current = ids ? ids.split(',') : [];
    const known = seen.current;
    seen.current = new Set(current);
    if (!known) return;
    const fresh = current.filter((id) => !known.has(id));
    if (fresh.length > 0) setArrived(new Set(fresh));
  }, [ids, ready]);
  // Each glow runs once, then the class comes off.
  useEffect(() => {
    if (arrived.size === 0) return;
    const timer = window.setTimeout(() => setArrived(new Set()), 1300);
    return () => window.clearTimeout(timer);
  }, [arrived]);
  return arrived;
}

/** Minutes from `iso` until now (read on each render, like formatElapsed). */
const minutesSince = (iso: string) => (Date.now() - Date.parse(iso)) / 60_000;

/** Draw again every minute, so waiting times (and their colour) stay current. */
function useMinuteTick() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);
}

/**
 * A-372: when a wait turns amber, then red (minutes). A phone order's customer is coming to
 * collect, and a held sale is waiting too; a table is eating, so it gets longer. The business
 * sets the minutes in Settings → Business (A-390).
 */
function waitLevel(
  kind: keyof WaitTimes,
  since: string,
  limits: WaitTimes,
): 'amber' | 'red' | null {
  const minutes = minutesSince(since);
  const limit = limits[kind];
  return minutes >= limit.red ? 'red' : minutes >= limit.amber ? 'amber' : null;
}

/**
 * A-372: a strip across the top of a tile that has waited long, saying what to do next (the time
 * stays on the tile's last line). Phone orders: CHECK FOOD READY? at 15 min (check the kitchen), CALL
 * CUSTOMER at 30. Tables: CHECK TABLE at 30, LONG STAY at 45. Held: STILL ON HOLD at 15, HELD TOO
 * LONG at 30. Amber stays still; red fades every 1.4 s (still too for tills set to reduce motion).
 */
function WaitBand({ band }: { band: Band }) {
  const { t } = useTranslation('pos');
  return (
    <span
      className={cn(
        'absolute inset-x-0 top-0 text-[11px] leading-[18px] font-black tracking-wider uppercase',
        // Only red blinks: it's the one to act on now.
        band.tone === 'amber'
          ? 'bg-status-warning text-black'
          : band.tone === 'ready'
            ? 'bg-status-success text-white'
            : 'bg-destructive text-white motion-safe:animate-[late-fade_1.4s_ease-in-out_infinite]',
      )}
    >
      {t(`classic.waitBand.${band.key}`)}
    </span>
  );
}

/** A tile's strip: what to do next (A-372), or that the food is ready (A-390). */
interface Band {
  tone: 'amber' | 'red' | 'ready';
  /** Under classic.waitBand. */
  key: string;
}

/** Where an order's food is, from its open kitchen tickets (A-390). */
type KitchenStatus = 'new' | 'preparing' | 'ready';

interface FoodState {
  status: KitchenStatus;
  /** The oldest ticket still cooking was sent: the kitchen's clock. */
  sentAt: string;
  /** Every ticket ready (status `ready`): the last one's ready time, the customer's clock. */
  readyAt: string;
}

const LEVEL_RANK = { amber: 1, red: 2 } as const;

function levelFor(since: string, limit: WaitLimit): 'amber' | 'red' | null {
  const minutes = minutesSince(since);
  return minutes >= limit.red ? 'red' : minutes >= limit.amber ? 'amber' : null;
}

/**
 * The strip on a tile (A-372, A-391). Without a kitchen screen, or with no food in the kitchen,
 * it follows how long the bill has waited. With a kitchen screen it follows the food's stage, so
 * it names whoever is late:
 * - still cooking: the kitchen, timed from when it was sent (Kitchen slow → Chase kitchen);
 *   a table's own Check table / Long stay shows instead when it's the more urgent;
 * - ready, takeaway / phone / held: the customer, timed from when it was ready (Food ready →
 *   Food waiting → Call customer);
 * - ready, table: Food ready, unless the table itself is red (Long stay).
 */
/**
 * Whose wait times a bill follows (A-392, A-393). With a kitchen screen a phone order is always
 * waiting on its customer once nothing is cooking: food ready, or nothing in the kitchen at all.
 * Both use the "Food ready, customer not here" times and say Food waiting → Call customer.
 */
function clockOf(kind: Kind, kitchenScreen: boolean): Kind | 'collect' {
  return kitchenScreen && kind === 'phone' ? 'collect' : kind;
}

function tileBand({
  kind,
  wait,
  food,
  kitchenScreen,
  limits,
}: {
  kind: Kind;
  wait: 'amber' | 'red' | null;
  food: FoodState | undefined;
  kitchenScreen: boolean;
  limits: WaitTimes;
}): Band | null {
  const own: Band | null = wait
    ? { tone: wait, key: `${clockOf(kind, kitchenScreen)}.${wait}` }
    : null;
  if (!kitchenScreen || !food) return own;
  if (food.status !== 'ready') {
    const level = levelFor(food.sentAt, limits.kitchen);
    const late: Band | null = level ? { tone: level, key: `kitchen.${level}` } : null;
    if (kind !== 'tables') return late;
    if (!late) return own;
    if (!own) return late;
    return LEVEL_RANK[own.tone as 'amber' | 'red'] > LEVEL_RANK[late.tone as 'amber' | 'red']
      ? own
      : late;
  }
  if (kind === 'tables') return wait === 'red' ? own : { tone: 'ready', key: 'ready' };
  const level = levelFor(food.readyAt, limits.collect);
  return level ? { tone: level, key: `collect.${level}` } : { tone: 'ready', key: 'ready' };
}

/**
 * Per order: `ready` when every open ticket is ready, `preparing` once the kitchen started any,
 * else `new`. Served / picked-up tickets (COMPLETED) aren't in the list, so food all handed over
 * shows nothing. Cancellation tickets don't count.
 */
function kitchenStatusByOrder(kots: Kot[] | undefined): Map<string, FoodState> {
  const byOrder = new Map<string, Kot[]>();
  for (const k of kots ?? []) {
    if (k.kind !== 'SEND' || k.status === 'COMPLETED') continue;
    byOrder.set(k.orderId, [...(byOrder.get(k.orderId) ?? []), k]);
  }
  const out = new Map<string, FoodState>();
  const earliest = (xs: string[]) => xs.reduce((a, b) => (a < b ? a : b));
  const latest = (xs: string[]) => xs.reduce((a, b) => (a > b ? a : b));
  for (const [orderId, list] of byOrder) {
    const cooking = list.filter((k) => k.status !== 'READY');
    out.set(orderId, {
      status: !cooking.length
        ? 'ready'
        : list.some((k) => k.status !== 'NEW')
          ? 'preparing'
          : 'new',
      sentAt: earliest((cooking.length ? cooking : list).map((k) => k.createdAt)),
      readyAt: latest(list.map((k) => k.readyAt ?? k.createdAt)),
    });
  }
  return out;
}

const itemCount = (o: Order) =>
  o.lines.length > 0 ? o.lines.reduce((n, l) => n + l.quantity, 0) : o.totals.itemCount;

/** The hold label, a phone number without the spaces older ones were saved with (A-386). */
const labelOf = (o: Order) => (o.holdLabel ? unspacedDigits(o.holdLabel) : undefined);

/** A saved order whose items were all removed (A-384). */
const isEmpty = (o: Order) => itemCount(o) === 0;

/**
 * Current Sales' All view with more than one group (A-349): every group in its own row, always on
 * screen in the same place (Tables, Phone orders, Held; empty ones left out), one row of tiles
 * each with its own ‹ › and "page / pages". A busy group pages without moving the others.
 */
function GroupLanes({
  groups,
  loadingLabel,
  columns,
  resetKey,
  renderTile,
}: {
  groups: readonly { key: Kind; label: string; color: string; orders: Order[] }[];
  /** Phone orders and held sales still being sorted (A-371): one placeholder row. */
  loadingLabel?: string | undefined;
  columns: number;
  resetKey: string;
  renderTile: (o: Order, index: number) => ReactNode;
}) {
  const { t } = useTranslation('pos');
  const [pages, setPages] = useState<Partial<Record<Kind, number>>>({});
  // A new search or table filter starts every row on its first page.
  const [lastKey, setLastKey] = useState(resetKey);
  if (lastKey !== resetKey) {
    setLastKey(resetKey);
    setPages({});
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
      {groups.map((g) => {
        const count = Math.max(1, Math.ceil(g.orders.length / columns));
        const page = Math.min(pages[g.key] ?? 0, count - 1);
        const go = (to: number) => setPages((p) => ({ ...p, [g.key]: to }));
        const shown = g.orders.slice(page * columns, page * columns + columns);
        // How many sit on the pages either side, shown on the ‹ › buttons (A-373).
        const before = page * columns;
        const after = Math.max(0, g.orders.length - (page + 1) * columns);
        return (
          <section
            key={g.key}
            aria-label={g.label}
            // Rows share the free height (a tile needs ~6rem), up to a full-size tile.
            className="flex max-h-48 min-h-[7rem] flex-1 flex-col gap-1"
          >
            <div className="flex items-center gap-2 border-b px-1 pb-0.5">
              <span aria-hidden className="size-2 rounded-full" style={{ background: g.color }} />
              <h2 className="text-xs font-extrabold tracking-wide text-foreground/80 uppercase">
                {g.label} · {g.orders.length}
              </h2>
              {count > 1 && (
                <span className="ml-auto text-xs font-bold text-muted-foreground tabular">
                  {page + 1} / {count}
                </span>
              )}
            </div>
            <div className="flex min-h-0 flex-1 gap-1.5">
              <ClassicButton
                tone={TILE_TONE[g.key]}
                className={PAGER}
                disabled={page === 0}
                aria-label={t('classic.previousOf', { name: g.label })}
                onClick={() => go(page - 1)}
              >
                <ChevronLeftIcon aria-hidden strokeWidth={3} />
                {before > 0 && <span className="text-sm font-black tabular">+{before}</span>}
              </ClassicButton>
              <div
                className="grid min-w-0 flex-1 gap-1.5"
                style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
              >
                {shown.map((o, i) => (
                  <Fragment key={o.id}>{renderTile(o, i)}</Fragment>
                ))}
              </div>
              <ClassicButton
                tone={TILE_TONE[g.key]}
                className={PAGER}
                disabled={page >= count - 1}
                aria-label={t('classic.nextOf', { name: g.label })}
                onClick={() => go(page + 1)}
              >
                <ChevronRightIcon aria-hidden strokeWidth={3} />
                {after > 0 && <span className="text-sm font-black tabular">+{after}</span>}
              </ClassicButton>
            </div>
          </section>
        );
      })}
      {loadingLabel && (
        <section
          aria-label={loadingLabel}
          aria-busy="true"
          className="flex max-h-48 min-h-[7rem] flex-1 flex-col gap-1"
        >
          <div className="flex items-center gap-2 border-b px-1 pb-0.5">
            <Loader2Icon aria-hidden className="size-3 animate-spin text-muted-foreground" />
            <h2 className="text-xs font-extrabold tracking-wide text-foreground/80 uppercase">
              {loadingLabel}
            </h2>
          </div>
          <div
            className="grid min-h-0 flex-1 gap-1.5 px-12"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {Array.from({ length: columns }, (_, i) => (
              <Skeleton key={i} className="h-full rounded-md" />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/** A row's ‹ › in the same colour as its tiles (A-373). */
const TILE_TONE = { tables: 'table', phone: 'parked', held: 'held' } as const;

/**
 * A-373: a row's ‹ › — wider, with a thick arrow and "+13" for what's on the other pages;
 * greyed out when there's nothing more that way.
 */
const PAGER =
  'h-full w-14 shrink-0 flex-col gap-1 px-0 shadow-md [&_svg]:size-8 disabled:shadow-none disabled:opacity-30';

type Kind = 'tables' | 'phone' | 'held';
type Group = 'all' | Kind;
