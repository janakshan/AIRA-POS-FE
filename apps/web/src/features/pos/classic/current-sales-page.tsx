import type { Order } from '@rbp/types';
import {
  ClassicButton,
  ConfirmDialog,
  PagedTileGrid,
  SearchInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  type TileSection,
  toast,
} from '@rbp/ui';
import { cn, formatElapsed, formatMoney, multiplyMoney } from '@rbp/utils';
import {
  ArrowRightIcon,
  BanknoteIcon,
  CheckCircle2Icon,
  ClockIcon,
  PauseCircleIcon,
  PencilLineIcon,
  ReceiptIcon,
  ReceiptTextIcon,
  UserIcon,
  UtensilsIcon,
  WrenchIcon,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { localeFor } from '@/app/i18n';
import { QueryError } from '@/components/query-error';
import { Screen } from '@/components/screen';
import { useErrorMessage } from '@/components/use-error-message';
import { useLocalizedName } from '@/features/catalog/lib/localized-name';
import { ClassicFrame } from '@/layouts/classic/classic-frame';
import { useMediaQuery } from '@/lib/use-media-query';
import { useOrder, useOrders, useResumeOrder } from '../api/orders';
import { usePosSettings } from '../api/queries';
import { useReleaseOrder } from '@/features/restaurant/api/queries';
import { ReceiptDialog, type ReceiptTarget } from '../components/receipt-dialog';
import { useCart } from '../hooks/use-cart';
import { useSaleActions } from '../hooks/use-sale-actions';

/**
 * Classic "Current Sales" (old frmBaskets): every open bill as a tile — purple for tables, amber
 * for parked sales (green stays for money), the open one in blue. Tap one to see the bill and
 * Continue or Cash Pay; the big green Next Customer starts a new sale. Every paid sale lands here.
 */
export function CurrentSalesPage() {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const nameOf = useLocalizedName();
  const cart = useCart();
  const held = useOrders({ status: 'HELD', pageSize: 100 });
  const tables = useOrders({ status: 'OPEN', type: 'DINE_IN', pageSize: 100 }, cart.restaurant);
  const resume = useResumeOrder();
  // Short bill (old "Print Short Receipt"): printed straight away, no preview.
  const [shortBill, setShortBill] = useState<ReceiptTarget | null>(null);
  const phone = useMediaQuery('(max-width: 767.98px)');
  // Short tills (1366×768 with the browser bar): two rows of tiles, so a tile's four lines fit.
  const short = useMediaQuery('(max-height: 800px)');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const allTableOrders = cart.restaurant ? (tables.data?.items ?? []).filter((o) => o.table) : [];
  // Tables with an open bill, for the Table filter (T1, T2 … T10, then O1 …).
  const tableChoices = [
    ...new Map(allTableOrders.flatMap((o) => (o.table ? [[o.table.id, o.table.name]] : []))),
  ].sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }));
  // Search (customer, table, order, item) and the Table filter narrow both groups.
  const [query, setQuery] = useState('');
  const [tableId, setTableId] = useState<string>(ALL_TABLES);
  const filtering = !!query.trim() || tableId !== ALL_TABLES;
  const needle = query.trim().toLocaleLowerCase();
  const matches = (o: Order) =>
    !needle ||
    [
      o.table?.name,
      o.number,
      o.holdLabel,
      o.customer?.name,
      o.customer?.phone,
      ...o.lines.flatMap((l) => [nameOf(l), l.name, l.code]),
    ].some((v) => v?.toLocaleLowerCase().includes(needle));
  const tableOrders = allTableOrders.filter(
    (o) => (tableId === ALL_TABLES || o.table?.id === tableId) && matches(o),
  );
  const parkedOrders = tableId === ALL_TABLES ? (held.data?.items ?? []).filter(matches) : [];
  const clearFilters = () => {
    setQuery('');
    setTableId(ALL_TABLES);
  };
  // Tables and parked sales are separate groups, like categories: chips filter, headings divide.
  const [group, setGroup] = useState<Group>('all');
  const grouped = tableOrders.length > 0 && parkedOrders.length > 0;
  const shown: Group = grouped ? group : 'all';
  const orders: Order[] = [
    ...(shown !== 'parked' ? tableOrders : []),
    ...(shown !== 'tables' ? parkedOrders : []),
  ];
  const sectionOf = (o: Order): TileSection | null =>
    grouped && shown === 'all'
      ? o.table
        ? { key: 'tables', label: t('classic.tables'), color: 'var(--classic-table)' }
        : { key: 'parked', label: t('classic.parked'), color: 'var(--classic-parked)' }
      : null;
  // The bill shows only for a tapped sale; until then the tiles take the whole width.
  const selected = selectedId ? orders.find((o) => o.id === selectedId) : undefined;
  // Only a sale with changes holds the till: an untouched resumed order is simply let go.
  const draftBusy = cart.edited;
  const fmt = (o: Order) => formatMoney(o.totals.total, locale);

  // Unfiltered, so clearing a search doesn't make every tile "arrive".
  const arrived = useArrived([...allTableOrders, ...(held.data?.items ?? [])], !held.isPending);
  const pageSize = phone ? 4 : short ? (selected ? 6 : 12) : selected ? 12 : 18;

  const sale = useSaleActions(cart);
  const release = useReleaseOrder();
  // Opening another sale while one is open on the till: ask Leave or Park first.
  const [pending, setPending] = useState<{ order: Order; pay: boolean } | null>(null);
  const [leaving, setLeaving] = useState(false);

  const load = (order: Order, pay: boolean) =>
    resume.mutate(order.id, {
      onSuccess: (loaded) => {
        cart.loadOrder(loaded);
        navigate(pay ? '/pos?pay=1' : '/pos');
      },
      onError: (e) => toast.error(errorMessage(e)),
    });

  /** Let go of a resumed order nobody changed: it stays as saved, back in the list. */
  const releaseUntouched = async () => {
    if (!cart.order || cart.edited) return;
    await release.mutateAsync(cart.order.id).catch(() => undefined);
    cart.clear();
  };

  const open = async (order: Order, pay: boolean) => {
    if (draftBusy) return setPending({ order, pay });
    if (cart.order?.id !== order.id) await releaseUntouched();
    load(order, pay);
  };

  const nextCustomer = async () => {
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
        kept = sent ? (await sale.sendToKitchen()) !== null : true;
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
      if (kept) load(pending.order, pending.pay);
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
        await release.mutateAsync(cart.order.id).catch(() => undefined);
        cart.clear();
      } else if (!(await sale.cancelSale())) {
        return;
      }
      load(pending.order, pending.pay);
    } finally {
      setLeaving(false);
      setPending(null);
    }
  };

  const openName = cart.table?.name ?? cart.order?.number;
  const openAmount = formatMoney(cart.totals?.total ?? { amount: 0, currency: 'LKR' }, locale);

  const error = held.error ?? tables.error;

  return (
    // No action column here: Next Customer is New Sale, and Tools sits on the toolbar.
    <ClassicFrame title={t('classic.currentSales')}>
      <Screen
        id="POS-010"
        title={t('classic.currentSales')}
        // Phones: tiles above the bill. Wider: tiles beside it.
        className={cn(
          'grid h-full gap-2 p-2',
          selected &&
            'grid-rows-[minmax(0,1fr)_minmax(0,1.3fr)] md:grid-cols-[minmax(0,1fr)_20rem] md:grid-rows-1 lg:grid-cols-[minmax(0,1fr)_28rem]',
        )}
      >
        <div className="flex min-h-0 flex-col gap-2">
          {draftBusy && (
            <div
              role="status"
              className="flex items-center justify-between gap-3 rounded-md bg-status-warning/15 py-1.5 pr-1.5 pl-3 text-base font-medium"
            >
              {t('classic.leave.banner')}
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
              placeholder={t('classic.searchSales')}
              aria-label={t('classic.searchSales')}
              clearLabel={t('classic.clearFilters')}
              className="min-w-48 flex-1 [&_input]:h-12 [&_input]:text-base"
            />
            {tableChoices.length > 0 && (
              <Select value={tableId} onValueChange={setTableId}>
                <SelectTrigger className="h-12! w-40 text-base" aria-label={t('classic.table')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_TABLES}>{t('classic.allTables')}</SelectItem>
                  {tableChoices.map(([id, name]) => (
                    <SelectItem key={id} value={id}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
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
                    ['all', t('classic.all'), tableOrders.length + parkedOrders.length],
                    ['tables', t('classic.tables'), tableOrders.length],
                    ['parked', t('classic.parked'), parkedOrders.length],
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
                void tables.refetch();
              }}
            />
          ) : (
            <PagedTileGrid
              className="min-h-0 flex-1"
              items={orders}
              sectionOf={sectionOf}
              resetKey={`${shown}|${tableId}|${needle}`}
              pageSize={pageSize}
              columns={phone ? 2 : selected ? 3 : 6}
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
                  <p className="text-2xl font-bold text-muted-foreground">{t('hold.empty')}</p>
                )
              }
              renderItem={(o, index) => {
                const isSelected = o.id === selected?.id;
                return (
                  <ClassicButton
                    tone={o.table ? 'table' : 'parked'}
                    aria-pressed={isSelected}
                    className={cn(
                      'relative h-full max-h-40 min-h-0 w-full flex-col gap-0.5 rounded-xl py-1.5 [@media(max-height:700px)]:gap-0 [@media(max-height:700px)]:py-1',
                      // Tiles fade in one after another (page, filter, search); selection eases.
                      'transition-[background-color,color,box-shadow,transform,filter] duration-200 motion-safe:animate-in motion-safe:duration-200 motion-safe:fill-mode-both motion-safe:zoom-in-95 motion-safe:fade-in',
                      isSelected &&
                        'bg-classic-tile-selected text-classic-tile-selected-fg shadow-lg ring-2 ring-classic-tile-selected ring-offset-2 ring-offset-background motion-safe:-translate-y-0.5',
                      arrived.has(o.id) && 'motion-safe:animate-[tile-arrive_1.2s_ease-out]',
                    )}
                    style={{ animationDelay: `${Math.min((index % pageSize) * 25, 250)}ms` }}
                    // Tapping the open bill's tile again closes it.
                    onClick={() => setSelectedId(isSelected ? null : o.id)}
                  >
                    {isSelected && (
                      <CheckCircle2Icon
                        aria-hidden
                        className="absolute top-1.5 right-1.5 size-5! motion-safe:animate-in motion-safe:duration-200 motion-safe:zoom-in-50 motion-safe:fade-in"
                      />
                    )}
                    <span className="flex max-w-full items-center gap-1.5 truncate text-base sm:text-xl sm:[@media(max-height:700px)]:text-lg">
                      {o.table ? (
                        <UtensilsIcon aria-hidden className="size-4! opacity-80" />
                      ) : (
                        <PauseCircleIcon aria-hidden className="size-4! opacity-80" />
                      )}
                      <span className="truncate">{o.table?.name ?? o.holdLabel ?? o.number}</span>
                    </span>
                    {/* A table can carry several bills (shared table): say whose this is. */}
                    {o.table && (
                      <span className="max-w-full truncate text-sm font-medium opacity-80">
                        {o.customer?.name ?? o.number}
                      </span>
                    )}
                    <span className="text-lg font-black tabular sm:text-2xl sm:[@media(max-height:700px)]:text-xl">
                      {fmt(o)}
                    </span>
                    <span className="text-sm font-medium opacity-80">
                      {t('items', { count: itemCount(o) })} ·{' '}
                      {formatElapsed(o.heldAt ?? o.createdAt)}
                    </span>
                  </ClassicButton>
                );
              }}
            />
          )}
          <ClassicButton
            tone="takeaway"
            className="group h-14 shrink-0 rounded-xl text-xl sm:h-20 sm:text-3xl sm:[&_svg]:size-8 sm:[@media(max-height:800px)]:h-14 sm:[@media(max-height:800px)]:text-2xl"
            disabled={release.isPending}
            onClick={() => (draftBusy ? navigate('/pos') : void nextCustomer())}
          >
            {draftBusy ? t('classic.backToSale') : t('classic.nextCustomer')}
            <ArrowRightIcon
              aria-hidden
              className="transition-transform duration-200 group-hover:translate-x-1 group-active:translate-x-1.5"
            />
          </ClassicButton>
        </div>

        {selected && (
          <BillPanel
            // A new bill remounts the panel so its content cross-fades in.
            key={selected.id}
            order={selected}
            locale={locale}
            busy={resume.isPending || release.isPending}
            onContinue={() => void open(selected, false)}
            onPay={() => void open(selected, true)}
            {...(selected.table
              ? { onShortBill: () => setShortBill({ orderId: selected.id, direct: 'bill' }) }
              : {})}
          />
        )}
        <ReceiptDialog target={shortBill} onOpenChange={(o) => !o && setShortBill(null)} />
      </Screen>
      <ConfirmDialog
        open={!!pending}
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
function BillPanel({
  order: listed,
  locale,
  busy,
  onContinue,
  onPay,
  onShortBill,
}: {
  order: Order;
  locale: string;
  busy: boolean;
  onContinue: () => void;
  onPay: () => void;
  /** Table bills: the unpaid "short bill" the table checks before paying (REST-007). */
  onShortBill?: () => void;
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
  const ago = formatElapsed(order.heldAt ?? order.createdAt);

  return (
    <aside
      aria-label={t('classic.billOf', {
        name: order.table ? `${order.table.name} · ${order.number}` : order.number,
      })}
      className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card shadow-md"
    >
      <header className="shrink-0 border-b px-4 pt-3 pb-2.5 motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in motion-safe:slide-in-from-right-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="min-w-0 truncate text-3xl font-black">
            {order.table?.name ?? order.holdLabel ?? order.number}
          </h2>
          <span
            className={cn(
              'flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-sm font-bold',
              order.table
                ? 'bg-classic-table text-classic-table-fg'
                : 'bg-classic-parked text-classic-parked-fg',
            )}
          >
            {order.table ? (
              <UtensilsIcon aria-hidden className="size-3.5" />
            ) : (
              <PauseCircleIcon aria-hidden className="size-3.5" />
            )}
            {order.table ? t('classic.tableTag') : t('classic.parked')}
          </span>
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted-foreground [&_svg]:size-3.5">
          <span className="flex items-center gap-1">
            <ReceiptIcon aria-hidden /> {order.number}
          </span>
          <span className="flex items-center gap-1">
            <UserIcon aria-hidden /> {order.customer?.name ?? order.createdBy}
          </span>
          <span className="flex items-center gap-1">
            <ClockIcon aria-hidden /> {t('classic.ago', { ago })}
          </span>
        </p>
      </header>

      <ul className="min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto px-4 text-lg">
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
              <span className="block truncate font-medium">{nameOf(l)}</span>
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

      <footer className="shrink-0 space-y-3 border-t bg-muted/30 p-3">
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
        <div className="grid grid-cols-2 gap-2">
          {onShortBill && (
            <ClassicButton
              tone="plain"
              className={cn(ACTION, 'col-span-2')}
              disabled={busy}
              onClick={onShortBill}
            >
              <ReceiptTextIcon aria-hidden className={ICON_NUDGE} />
              <span className="truncate">{t('classic.shortBill')}</span>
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
          <ClassicButton tone="cash" className={ACTION} disabled={busy} onClick={onPay}>
            <BanknoteIcon aria-hidden className={ICON_NUDGE} />
            <span className="truncate">{t('classic.cashPay')}</span>
          </ClassicButton>
        </div>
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

/** Table filter value for "every table" (Select items can't use an empty value). */
const ALL_TABLES = 'all';

const itemCount = (o: Order) =>
  o.lines.length > 0 ? o.lines.reduce((n, l) => n + l.quantity, 0) : o.totals.itemCount;

type Group = 'all' | 'tables' | 'parked';
