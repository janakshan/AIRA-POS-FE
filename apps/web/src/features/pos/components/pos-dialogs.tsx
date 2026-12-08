import { toast } from '@rbp/ui';
import { formatMoney } from '@rbp/utils';
import { useTranslation } from 'react-i18next';
import { WhenOpen } from '@/components/when-open';
import { supports } from '@/lib/integration';
import { localeFor } from '@/app/i18n';
import { useMe } from '@/features/auth/api/queries';
import { useAccess } from '@/features/auth/hooks/use-access';
import { useQuickPadLayout } from '@/features/catalog/api/queries';
import { TablesDialog } from '@/features/restaurant/components/tables-dialog';
import { StaffMealDialog } from '@/features/staff/components/staff-meal-dialog';
import type { PosController } from '../hooks/use-pos-controller';
import { ChargeDialog } from './charge-dialog';
import { CustomerSelectorDialog } from './customer-selector-dialog';
import { DeliveryDialog } from './delivery-dialog';
import { DiscountDialog } from './discount-dialog';
import { ApprovalDialog } from './approval-dialog';
import { HeldSalesDialog } from './held-sales-dialog';
import { HoldDialog } from './hold-dialog';
import { NoteDialog } from './note-dialog';
import { OpenItemDialog } from './open-item-dialog';
import { PriceDialog } from './price-dialog';
import { ProductSearchDialog } from './product-search-dialog';
import { QuantityDialog } from './quantity-dialog';
import { ReceiptDialog } from './receipt-dialog';
import { ReturnDialog } from './return-dialog';
import { SalesHistoryDialog } from './sales-history-dialog';
import { SplitBillDialog } from './split-bill-dialog';

/**
 * Every sale-screen dialog except payment (each screen style has its own pay step).
 * Shared by the Modern and Classic sale screens.
 */
export function PosDialogs({ pos, onNewSale }: { pos: PosController; onNewSale?: () => void }) {
  const { t, i18n } = useTranslation('pos');
  const { data: me } = useMe();
  const { hasFeature } = useAccess();
  const { cart, sale, nameOf, editing, receipt } = pos;
  const noteLine = cart.lines.find((l) => l.lineId === pos.noteLineId);
  // The table picker's tiles follow the Quick Pad tile shade, like the item tiles (A-358).
  const quickPad = useQuickPadLayout(undefined, me?.device?.id ?? null);

  return (
    <>
      <WhenOpen open={pos.searchOpen}>
        <ProductSearchDialog
          open={pos.searchOpen}
          onOpenChange={pos.setSearchOpen}
          initialQuery={pos.searchSeed}
          quantities={cart.quantities}
          onAdd={(product, quantity) => pos.add(product, 'search', quantity)}
          saleSummary={
            cart.totals
              ? `${t('items', { count: cart.totals.itemCount })} · ${formatMoney(cart.totals.total, localeFor(i18n.language))}`
              : ''
          }
        />
      </WhenOpen>
      <WhenOpen open={pos.openItemOpen}>
        <OpenItemDialog
          open={pos.openItemOpen}
          onOpenChange={pos.setOpenItemOpen}
          currency={me?.tenant.currency ?? 'LKR'}
          onAdd={pos.addOpenItem}
        />
      </WhenOpen>
      <WhenOpen open={pos.customerOpen}>
        <CustomerSelectorDialog
          open={pos.customerOpen}
          onOpenChange={pos.setCustomerOpen}
          onSelect={cart.setCustomer}
        />
      </WhenOpen>
      <WhenOpen open={pos.discountTarget !== undefined}>
        <DiscountDialog
          open={pos.discountTarget !== undefined}
          onOpenChange={(open) => !open && pos.setDiscountTarget(undefined)}
          cart={cart}
          productId={pos.discountTarget ?? null}
        />
      </WhenOpen>
      <WhenOpen open={pos.chargesOpen}>
        <ChargeDialog open={pos.chargesOpen} onOpenChange={pos.setChargesOpen} cart={cart} />
      </WhenOpen>
      <WhenOpen open={!!pos.priceLineId}>
        <PriceDialog
          line={cart.lines.find((l) => l.lineId === pos.priceLineId)}
          cart={cart}
          onOpenChange={(open) => !open && pos.setPriceLineId(null)}
        />
      </WhenOpen>
      <WhenOpen open={!!receipt}>
        <ReceiptDialog
          target={receipt}
          onOpenChange={(open) => !open && pos.setReceipt(null)}
          {...(receipt?.afterSale
            ? {
                onNewSale: () => {
                  pos.setReceipt(null);
                  onNewSale?.();
                },
              }
            : {})}
        />
      </WhenOpen>
      {hasFeature('HR') && (
        <WhenOpen open={pos.mealOpen}>
          <StaffMealDialog
            open={pos.mealOpen}
            onOpenChange={pos.setMealOpen}
            locationId={me?.currentLocation?.id ?? ''}
            source="POS"
            lines={cart.lines.map((l) => ({
              productId: l.productId,
              name: l.product?.name ?? l.snapshot.name,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
            }))}
            onDone={() => cart.clear()}
          />
        </WhenOpen>
      )}
      <WhenOpen open={pos.holdOpen}>
        <HoldDialog
          open={pos.holdOpen}
          onOpenChange={pos.setHoldOpen}
          defaultLabel={cart.customer?.name ?? ''}
          onHold={(label) => void pos.hold(label)}
          busy={sale.saving}
        />
      </WhenOpen>
      <WhenOpen open={pos.heldOpen}>
        <HeldSalesDialog
          open={pos.heldOpen}
          onOpenChange={pos.setHeldOpen}
          draftEmpty={cart.lines.length === 0 && !cart.order}
          onResumed={(order, wasHeld) => cart.loadOrder(order, wasHeld)}
        />
      </WhenOpen>
      <WhenOpen open={pos.historyOpen}>
        <SalesHistoryDialog
          open={pos.historyOpen}
          onOpenChange={pos.setHistoryOpen}
          onReceipt={(orderId) => pos.setReceipt({ orderId })}
          onReturnReceipt={(orderId, returnId) => pos.setReceipt({ orderId, returnId })}
          onKot={(orderId) => pos.setReceipt({ orderId, direct: 'kot' })}
          onReturn={(orderId) => {
            pos.setHistoryOpen(false);
            pos.setReturnOrderId(orderId);
          }}
        />
      </WhenOpen>
      <WhenOpen open={!!pos.returnOrderId}>
        <ReturnDialog
          orderId={pos.returnOrderId}
          onOpenChange={(open) => !open && pos.setReturnOrderId(null)}
          onDone={(order, returnId) => {
            pos.setReturnOrderId(null);
            if (supports('returnReceipt')) pos.setReceipt({ orderId: order.id, returnId });
            else toast.info(t('common:needsApi.returnReceipt'));
          }}
        />
      </WhenOpen>
      <WhenOpen open={!!editing}>
        <QuantityDialog
          open={!!editing}
          onOpenChange={(open) => !open && pos.setEditingLineId(null)}
          name={editing ? nameOf(editing.product ?? editing.snapshot) : ''}
          quantity={editing?.quantity ?? 1}
          min={editing?.sent ?? 1}
          onConfirm={(q) => editing && void sale.setQuantity(editing.lineId, q)}
        />
      </WhenOpen>
      {cart.restaurant && (
        <>
          <WhenOpen open={!!pos.tablesMode}>
            <TablesDialog
              open={!!pos.tablesMode}
              onOpenChange={(open) => !open && pos.setTablesMode(null)}
              mode={pos.tablesMode ?? 'choose'}
              currentTableId={cart.table?.id ?? null}
              draftBusy={pos.draftBusy}
              canNewBill={!cart.order}
              onPickFree={(table) => void pos.pickTable(table)}
              onOpenOrder={pos.openTableOrder}
              onMerge={(orderId, table) => void pos.mergeFrom(orderId, table)}
              tileShade={quickPad.data?.tileShade ?? 'light'}
              tileColours={quickPad.data?.tileColours ?? 'soft'}
            />
          </WhenOpen>
          <WhenOpen open={!!pos.splitOrder}>
            <SplitBillDialog
              order={pos.splitOrder}
              onOpenChange={(open) => !open && pos.setSplitOrder(null)}
              onSplit={({ source }) => cart.loadOrder(source)}
              onOpenNew={(id) => void pos.openSplitBill(id)}
            />
          </WhenOpen>
          <WhenOpen open={pos.deliveryOpen}>
            <DeliveryDialog
              open={pos.deliveryOpen}
              onOpenChange={pos.setDeliveryOpen}
              initial={
                cart.delivery ?? (cart.customer?.phone ? { phone: cart.customer.phone } : {})
              }
              onSave={(delivery, customer) => {
                cart.setDelivery(delivery);
                pos.addDeliveryCharge();
                // Found by phone: the delivery is for them (keeps a customer already chosen).
                if (customer && cart.customer?.id !== customer.id) cart.setCustomer(customer);
                pos.setDeliveryOpen(false);
              }}
            />
          </WhenOpen>
          <WhenOpen open={!!noteLine}>
            <NoteDialog
              open={!!noteLine}
              onOpenChange={(open) => !open && pos.setNoteLineId(null)}
              name={noteLine ? nameOf(noteLine.product ?? noteLine.snapshot) : ''}
              note={noteLine?.note ?? ''}
              onSave={(note) => {
                if (noteLine) cart.setNote(noteLine.lineId, note);
                pos.setNoteLineId(null);
              }}
            />
          </WhenOpen>
          <ApprovalDialog />
        </>
      )}
      <p className="sr-only" aria-live="polite">
        {pos.announcement}
      </p>
    </>
  );
}
