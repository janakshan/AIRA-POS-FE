import type { Kot, Order } from '@rbp/types';
import { Button, Sheet, SheetContent, SheetTitle, toast } from '@rbp/ui';
import { formatMoney } from '@rbp/utils';
import { HistoryIcon, PauseCircleIcon, PencilLineIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { NeedsApi } from '@/components/needs-api';
import { useAccess } from '@/features/auth/hooks/use-access';
import { Screen } from '@/components/screen';
import { useErrorMessage } from '@/components/use-error-message';
import { useLocalizedName } from '@/features/catalog/lib/localized-name';
import { useKotPrinter } from '@/features/kitchen/components/use-kot-printer';
import { XReportButton } from '@/features/day-end/components/x-report-dialog';
import { useMediaQuery } from '@/lib/use-media-query';
import { CartBar } from '../components/cart-bar';
import { CartPanel } from '../components/cart-panel';
import { PaymentDialog } from '../components/payment-dialog';
import { PhoneOrderDialog } from '../components/phone-order-dialog';
import { PosDialogs } from '../components/pos-dialogs';
import { ProductSearch } from '../components/product-search';
import { QuickPad } from '../components/quick-pad';
import { SearchResults } from '../components/search-results';
import { usePosController } from '../hooks/use-pos-controller';
import { customerLabel } from '../lib/draft-customer';
import type { DraftCustomer } from '../store/cart-store';

/**
 * POS-001 Retail POS / REST-002 Restaurant POS (mode follows the location, see isRestaurantPos):
 * Quick Pad / search / scan → cart with persistent totals.
 */
export function PosHomePage() {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const nameOf = useLocalizedName();
  const pos = usePosController();
  // OFFLINE-04: splitting needs its own permission (no PIN), the server checks it too.
  const access = useAccess();
  const canSplit = access.can('pos.order.split');
  // A-419: merging needs the signed-in user's own permission too (the server answers 403
  // without it, whatever PIN is given), so the button isn't offered.
  const canMerge = access.can('pos.order.merge');
  const { cart, sale } = pos;
  const wide = useMediaQuery('(min-width: 1024px)');
  const errorMessage = useErrorMessage();
  const kotPrinter = useKotPrinter();

  // A-378: takeaway / delivery to the kitchen = a phone order, as on the Classic till: held under
  // the caller's number, then sent, so it stays listed (Held sales) until it's paid.
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [phoneDraft, setPhoneDraft] = useState(0);
  const [hadLines, setHadLines] = useState(cart.lines.length > 0);
  if (hadLines !== cart.lines.length > 0) {
    setHadLines(cart.lines.length > 0);
    if (cart.lines.length === 0) setPhoneDraft((n) => n + 1);
  }
  const finishPhoneOrder = (done: { order: Order; kots: Kot[] }, label: string | null) => {
    kotPrinter.printAtTill(done.kots, label);
    cart.clear();
    toast.success(t('classic.phoneOrderHeld', { number: done.order.number }));
  };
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
    finishPhoneOrder(done, customer ? customerLabel(customer) : label || null);
  };
  /** A saved phone order with items added: send them, back on hold under its number. */
  const addToPhoneOrder = async () => {
    try {
      const done = await sale.phoneOrder('', cart.customer?.id ?? null);
      if (done) {
        finishPhoneOrder(
          done,
          cart.customer ? customerLabel(cart.customer) : (done.order.holdLabel ?? null),
        );
      }
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const panel = (headingId: string, inSheet = false) => (
    <CartPanel
      cart={cart}
      headingId={headingId}
      inSheet={inSheet}
      onEditQuantity={pos.setEditingLineId}
      onOpenCustomer={() => pos.setCustomerOpen(true)}
      onOpenDiscount={pos.setDiscountTarget}
      onOpenCharges={() => pos.setChargesOpen(true)}
      onChangePrice={pos.setPriceLineId}
      sale={sale}
      // Pay-first dine-in: its KOT goes to the kitchen and prints before payment (A-408).
      onPay={() => void pos.startPay((kots) => kotPrinter.printAtTill(kots))}
      onHold={() => pos.setHoldOpen(true)}
      onStaffMeal={() => pos.setMealOpen(true)}
      onChooseTable={() => pos.setTablesMode('choose')}
      onTransfer={() => pos.setTablesMode('transfer')}
      onMerge={canMerge ? () => pos.setTablesMode('merge') : undefined}
      onSplit={canSplit ? () => void pos.startSplit() : undefined}
      onEditDelivery={() => pos.setDeliveryOpen(true)}
      onEditNote={pos.setNoteLineId}
      onBill={pos.bill}
      onPhoneOrder={() => (cart.order ? void addToPhoneOrder() : setPhoneOpen(true))}
    />
  );
  const title = t(cart.restaurant ? 'nav:items.restaurantPos' : 'nav:items.retailPos');

  return (
    <Screen
      id={cart.restaurant ? 'REST-002' : 'POS-001'}
      title={title}
      className="flex h-full flex-col lg:flex-row"
    >
      <h1 className="sr-only">{title}</h1>
      <section aria-label={title} className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
        <ProductSearch
          value={pos.query}
          onChange={pos.setQuery}
          onSubmit={pos.submitSearch}
          inputRef={pos.searchRef}
          onOpenFull={() => {
            pos.openSearch(pos.query);
            pos.setQuery('');
          }}
          actions={
            <>
              {/* A-418: an item not in the catalogue, typed name and price. */}
              {pos.canOpenItem && (
                <NeedsApi capability="openItem" className="shrink-0">
                  <Button
                    variant="outline"
                    size="pos"
                    className="shrink-0"
                    onClick={() => pos.setOpenItemOpen(true)}
                    aria-label={t('openItem.button')}
                  >
                    <PencilLineIcon />
                    <span className="hidden xl:inline">{t('openItem.button')}</span>
                  </Button>
                </NeedsApi>
              )}
              <Button
                variant="outline"
                size="pos"
                className="relative shrink-0"
                onClick={() => pos.setHeldOpen(true)}
                aria-label={`${t('hold.heldTitle')} (${pos.heldCount})`}
              >
                <PauseCircleIcon />
                <span className="hidden xl:inline">{t('hold.heldSales')}</span>
                {pos.heldCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 flex min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs font-bold text-primary-foreground tabular">
                    {pos.heldCount}
                  </span>
                )}
              </Button>
              <Button
                variant="outline"
                size="pos"
                className="shrink-0"
                onClick={() => pos.setHistoryOpen(true)}
                aria-label={t('history.title')}
              >
                <HistoryIcon />
                <span className="hidden xl:inline">{t('history.button')}</span>
              </Button>
              {/* POS-013 (A-421): this till's shift so far. */}
              <XReportButton variant="outline" size="pos" className="shrink-0" />
            </>
          }
        />
        {pos.results && (
          <SearchResults
            query={pos.term}
            results={pos.results}
            quantities={cart.quantities}
            onAdd={(p) => {
              if (pos.add(p, 'search', pos.inlineQuantity)) pos.setQuery('');
            }}
          />
        )}
        {/* Stay mounted while searching so the category the cashier was in is kept. */}
        <div hidden={!!pos.results}>
          <QuickPad
            cart={cart.quantities}
            onAdd={(productId, addsMore) => pos.tapTile(productId, addsMore)}
            selectedProductId={
              cart.lines.find((l) => l.lineId === cart.selectedId)?.productId ?? null
            }
          />
        </div>
      </section>

      {wide ? (
        <aside
          aria-labelledby="pos-sale-heading"
          className="flex min-h-0 w-96 shrink-0 flex-col border-l bg-card"
        >
          {panel('pos-sale-heading')}
        </aside>
      ) : (
        <>
          <CartBar cart={cart} onOpen={() => pos.setSheetOpen(true)} />
          <Sheet open={pos.sheetOpen} onOpenChange={pos.setSheetOpen}>
            <SheetContent
              side="bottom"
              closeLabel={t('closeSale')}
              className="flex h-[88dvh] flex-col gap-0 p-0"
              aria-describedby={undefined}
            >
              <SheetTitle className="sr-only">{t('sale')}</SheetTitle>
              {panel('pos-sale-sheet-heading', true)}
            </SheetContent>
          </Sheet>
        </>
      )}

      <PaymentDialog
        open={pos.payOpen}
        onOpenChange={pos.setPayOpen}
        cart={cart}
        sale={sale}
        onPaid={pos.paid}
      />
      <PosDialogs pos={pos} onNewSale={() => pos.searchRef.current?.focus()} />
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
            amount: formatMoney(l.itemTotal, locale),
          })),
          total: cart.totals ? formatMoney(cart.totals.total, locale) : '',
          kitchenUnits: cart.unsent,
        }}
        onConfirm={(order) => void phoneOrder(order)}
        busy={sale.saving || sale.restaurantBusy}
        resetKey={phoneDraft}
      />
    </Screen>
  );
}
