import { Button, ResponsiveDialog, Skeleton, toast } from '@rbp/ui';
import { formatMoney, formatPhone } from '@rbp/utils';
import type { Receipt } from '@rbp/types';
import { PrinterIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { QueryError } from '@/components/query-error';
import { useErrorMessage } from '@/components/use-error-message';
import { useAccess } from '@/features/auth/hooks/use-access';
import { useKotPrinter } from '@/features/kitchen/components/use-kot-printer';
import { canPrintKots, wasPrinted } from '@/features/kitchen/lib/printed-kots';
import { useKitchenScreen } from '@/features/restaurant/hooks/use-kitchen-screen';
import { api } from '@/lib/api';
import { usePrintReceipt, useReceipt } from '../api/orders';
import { ReceiptView } from './receipt-view';

export interface ReceiptTarget {
  orderId: string;
  returnId?: string;
  /**
   * Print at once, without the preview: `both` = the bill, then the kitchen tickets not printed
   * yet; `bill` = the bill only; `kot` = every kitchen ticket of the order (again: printed ones
   * say COPY); `kitchen` = only the kitchen tickets not printed yet, no bill (Close on the Paid
   * screen: a paid order's KOT always prints, A-408).
   */
  direct?: PrintParts;
  /**
   * The payment had items not yet sent to the kitchen (classic Paid screen). `false`: it had none,
   * e.g. a phone order sent before the customer came (A-330), so Print gives the bill only; the
   * kitchen has its ticket. Omitted: decide from the tickets this till has printed, as before.
   */
  newForKitchen?: boolean;
}

export type PrintParts = 'both' | 'bill' | 'kot' | 'kitchen';

/**
 * POS-009 Receipt preview after payment (or a reprint / return receipt). Printing goes to the
 * simulated receipt printer (audited; later copies are REPRINTs) and the browser print dialog.
 */
export function ReceiptDialog({
  target,
  onOpenChange,
  onNewSale,
}: {
  target: ReceiptTarget | null;
  onOpenChange: (open: boolean) => void;
  /** Shown right after a sale; omitted for reprints. */
  onNewSale?: () => void;
}) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const errorMessage = useErrorMessage();
  const receipt = useReceipt(target?.orderId, target?.returnId);
  const print = usePrintReceipt();
  // Kitchen tickets are read from GET /kots (kot.view or pos.sale.create); a role without
  // either still prints the bill.
  const canViewKots = canPrintKots(useAccess().can);
  const kitchenScreen = useKitchenScreen();
  // The copy this print recorded (ORIGINAL on the first print). Recording it refetches the receipt,
  // which then reads REPRINT; the paper must still say what was printed.
  const [printed, setPrinted] = useState<{ orderId: string; copy: Receipt['copy'] } | null>(null);

  // Kitchen tickets print through the shared KOT printer (own print copy, COPY on a reprint).
  const kotPrinter = useKotPrinter();
  const customer = receipt.data?.customer
    ? [
        receipt.data.customer.name,
        receipt.data.customer.phone && formatPhone(receipt.data.customer.phone),
      ]
        .filter(Boolean)
        .join(' · ')
    : null;

  /**
   * Kitchen tickets of the order, one per station, each its own print job (own cut).
   * `auto` (after the bill, or leaving a paid sale): takeaway / delivery only — paying sent their
   * food to the kitchen; dine-in tickets went out when the order was added to the table — and
   * only tickets not printed yet (A-408), so printing the bill again doesn't make the kitchen
   * cook twice. `manual` (KOT only, KOT button): every ticket of the order; ones printed before
   * say COPY. With a kitchen screen (A-389) `auto` prints nothing: the kitchen has the tickets.
   * `quiet`: no "no kitchen ticket" note (leaving the sale, where it would only be noise).
   */
  const printKitchenTickets = async (mode: 'auto' | 'manual', quiet = false) => {
    if (!target || target.returnId) return;
    const type = receipt.data?.orderType;
    if (mode === 'auto') {
      if (kitchenScreen || target.newForKitchen === false) return;
      if (type && type !== 'TAKEAWAY' && type !== 'DELIVERY') return;
    }
    if (!canViewKots) {
      // A paid takeaway's KOT must print (A-408): never skip it without a word.
      if (mode === 'manual' || type === 'TAKEAWAY' || type === 'DELIVERY') {
        toast.info(t('kot.noPermission'));
      }
      return;
    }
    try {
      const ofOrder = (
        await api.kots.list({
          orderId: target.orderId,
          ...(mode === 'manual' ? { includeCompleted: true } : {}),
        })
      ).filter((k) => k.orderId === target.orderId && k.kind === 'SEND');
      const kots =
        mode === 'manual'
          ? ofOrder
          : ofOrder.filter(
              (k) => (k.orderType === 'TAKEAWAY' || k.orderType === 'DELIVERY') && !wasPrinted(k),
            );
      if (mode === 'manual' && !kots.length) toast.info(t('kot.noneForOrder'));
      // Print (bill + KOT) on a takeaway / delivery with no ticket at all: the server makes one
      // only for items with a kitchen station at the location, so say so instead of nothing.
      if (mode === 'auto' && !quiet && type && !ofOrder.length) toast.info(t('kot.noStation'));
      kotPrinter.print(kots, customer);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const doPrint = (done?: () => void, parts: PrintParts = 'bill') => {
    if (!target) return;
    if (parts === 'kot' || parts === 'kitchen') {
      void printKitchenTickets(parts === 'kot' ? 'manual' : 'auto', true).finally(() => done?.());
      return;
    }
    print.mutate(
      { id: target.orderId, ...(target.returnId ? { returnId: target.returnId } : {}) },
      {
        onSuccess: async ({ printer, copy }) => {
          toast.success(t('receipt.sentToPrinter', { printer }));
          // Render the printed copy before the dialog opens; jsdom (tests) has no print dialog.
          flushSync(() => setPrinted({ orderId: target.orderId, copy }));
          if (!navigator.userAgent.includes('jsdom')) window.print();
          if (parts === 'both') await printKitchenTickets('auto');
          done?.();
        },
        onError: async (e) => {
          toast.error(errorMessage(e));
          // The bill failed, but a paid order's food still goes to the kitchen (A-408).
          if (parts === 'both') await printKitchenTickets('auto', true);
          done?.();
        },
      },
    );
  };

  /**
   * Leaving the receipt right after a sale (New sale, X, Esc): the kitchen tickets not printed
   * yet print first, so a paid order never goes without its KOT (A-408).
   */
  const leaving = useRef(false);
  const leave = (then: () => void) => {
    if (!onNewSale) return then();
    if (leaving.current) return;
    leaving.current = true;
    void printKitchenTickets('auto', true).finally(() => {
      leaving.current = false;
      then();
    });
  };

  const data =
    receipt.data && printed && printed.orderId === target?.orderId
      ? { ...receipt.data, copy: printed.copy }
      : receipt.data;

  // Direct print: once the receipt has loaded, print it and close (no preview dialog).
  // Keyed by the target object, not the order id: every Print press is a new target, so pressing
  // Print again for the same order prints again (as a REPRINT).
  const directDone = useRef<ReceiptTarget | null>(null);
  const direct = target?.direct;
  const loaded = !!receipt.data;
  useEffect(() => {
    if (!direct || !target || directDone.current === target) return;
    if (loaded) {
      directDone.current = target;
      doPrint(() => onOpenChange(false), direct);
    } else if (receipt.isError) {
      directDone.current = target;
      toast.error(errorMessage(receipt.error));
      // No bill without the receipt, but the kitchen tickets don't need it (A-408).
      if (direct === 'bill') onOpenChange(false);
      else
        void printKitchenTickets(direct === 'kot' ? 'manual' : 'auto', true).finally(() =>
          onOpenChange(false),
        );
    }
  });

  return (
    <>
      <ResponsiveDialog
        open={!!target && !direct}
        onOpenChange={(open) => (open ? onOpenChange(open) : leave(() => onOpenChange(false)))}
        title={
          data
            ? t(data.kind === 'RETURN' ? 'receipt.returnTitle' : 'receipt.title', {
                number: data.number,
              })
            : ' '
        }
        closeLabel={t('receipt.close')}
        footer={
          <>
            <Button
              variant="outline"
              size="pos"
              // Right after a sale the kitchen tickets follow the bill; a reprint is the bill only.
              onClick={() => doPrint(undefined, onNewSale ? 'both' : 'bill')}
              loading={print.isPending}
              disabled={!data}
            >
              <PrinterIcon /> {t('receipt.print')}
            </Button>
            {onNewSale ? (
              <Button size="pos" onClick={() => leave(onNewSale)}>
                {t('receipt.newSale')}
              </Button>
            ) : (
              <Button size="pos" variant="secondary" onClick={() => onOpenChange(false)}>
                {t('receipt.close')}
              </Button>
            )}
          </>
        }
      >
        <div data-screen-id="POS-009" className="space-y-4">
          {data?.change && data.change.amount > 0 && onNewSale && (
            <div
              className="rounded-xl bg-status-success/10 px-4 py-3 text-center"
              aria-live="polite"
            >
              <p className="text-sm text-muted-foreground">{t('receipt.changeDue')}</p>
              <p className="text-4xl font-bold tabular">{formatMoney(data.change, locale)}</p>
            </div>
          )}
          {receipt.isError ? (
            <QueryError error={receipt.error} onRetry={() => receipt.refetch()} />
          ) : !data ? (
            <Skeleton className="mx-auto h-96 max-w-[22rem]" />
          ) : (
            <div
              // Scrollable: keyboard users can focus it and scroll with the arrow keys.
              tabIndex={0}
              role="region"
              aria-label={data.number}
              className="max-h-[55dvh] overflow-y-auto rounded-lg bg-muted/40 p-3 focus-ring"
            >
              <ReceiptView receipt={data} />
            </div>
          )}
        </div>
      </ResponsiveDialog>
      {/* What the printer gets: a copy outside the dialog (also when printing direct, with no
        dialog), so it starts at the top of the page and takes the paper's width (58 or 80mm). */}
      {target &&
        data &&
        // While a kitchen ticket prints, it is the only thing on the paper.
        !kotPrinter.printCopy &&
        createPortal(
          <div data-print-root="receipt" className="hidden print:block">
            <ReceiptView receipt={data} print />
          </div>,
          document.body,
        )}
      {kotPrinter.printCopy}
    </>
  );
}
