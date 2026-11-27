import { Button, Sheet, SheetContent, SheetTitle } from '@rbp/ui';
import { HistoryIcon, PauseCircleIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Screen } from '@/components/screen';
import { useMediaQuery } from '@/lib/use-media-query';
import { CartBar } from '../components/cart-bar';
import { CartPanel } from '../components/cart-panel';
import { PaymentDialog } from '../components/payment-dialog';
import { PosDialogs } from '../components/pos-dialogs';
import { ProductSearch } from '../components/product-search';
import { QuickPad } from '../components/quick-pad';
import { SearchResults } from '../components/search-results';
import { usePosController } from '../hooks/use-pos-controller';

/**
 * POS-001 Retail POS / REST-002 Restaurant POS (mode follows the location, see isRestaurantPos):
 * Quick Pad / search / scan → cart with persistent totals.
 */
export function PosHomePage() {
  const { t } = useTranslation('pos');
  const pos = usePosController();
  const { cart, sale } = pos;
  const wide = useMediaQuery('(min-width: 1024px)');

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
      onPay={() => pos.setPayOpen(true)}
      onHold={() => pos.setHoldOpen(true)}
      onStaffMeal={() => pos.setMealOpen(true)}
      onChooseTable={() => pos.setTablesMode('choose')}
      onTransfer={() => pos.setTablesMode('transfer')}
      onEditDelivery={() => pos.setDeliveryOpen(true)}
      onEditNote={pos.setNoteLineId}
      onBill={pos.bill}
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
    </Screen>
  );
}
