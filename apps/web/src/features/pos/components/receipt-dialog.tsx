import { Button, ResponsiveDialog, Skeleton, toast } from '@rbp/ui';
import { formatMoney, formatPhone } from '@rbp/utils';
import type { Kot, Receipt } from '@rbp/types';
import { PrinterIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { QueryError } from '@/components/query-error';
import { useErrorMessage } from '@/components/use-error-message';
import { useAccess } from '@/features/auth/hooks/use-access';
import { KotTicket } from '@/features/kitchen/components/kot-ticket';
import { printedKots } from '@/features/kitchen/lib/printed-kots';
import { useKitchenScreen } from '@/features/restaurant/hooks/use-kitchen-screen';
import { api } from '@/lib/api';
import { usePrintReceipt, useReceipt } from '../api/orders';
import { ReceiptView } from './receipt-view';

export interface ReceiptTarget {
  orderId: string;
  returnId?: string;
  /**
   * Print at once, without the preview (classic Paid screen): `both` = the bill, then the kitchen
   * tickets the first time; `bill` = the bill only; `kot` = the kitchen tickets only (again).
   */
  direct?: PrintParts;
  /**
   * The payment had items not yet sent to the kitchen (classic Paid screen). `false`: it had none,
   * e.g. a phone order sent before the customer came (A-330), so Print gives the bill only; the
   * kitchen has its ticket. Omitted: decide from the tickets this till has printed, as before.
   */
  newForKitchen?: boolean;
}

export type PrintParts = 'both' | 'bill' | 'kot';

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
  // Kitchen tickets are read from GET /kots (kot.view); a role without it still prints the bill.
  const canViewKots = useAccess().can('kot.view');
  const kitchenScreen = useKitchenScreen();
  // The copy this print recorded (ORIGINAL on the first print). Recording it refetches the receipt,
  // which then reads REPRINT; the paper must still say what was printed.
  const [printed, setPrinted] = useState<{ orderId: string; copy: Receipt['copy'] } | null>(null);

  // A kitchen ticket being printed (the print copy shows it instead of the receipt).
  const [ticket, setTicket] = useState<{ kot: Kot; copy: boolean } | null>(null);

  /**
   * Kitchen tickets of the order, one per station, each its own print job (own cut).
   * `auto` (after the bill): takeaway / delivery only — paying sent their food to the kitchen;
   * dine-in tickets went out when the order was added to the table — and only tickets this
   * terminal hasn't printed yet, so printing the bill again doesn't make the kitchen cook twice.
   * `manual` (KOT only): every ticket of the order; ones printed before say COPY.
   * With a kitchen screen (A-389) `auto` prints nothing: the kitchen already has the tickets.
   */
  const printKitchenTickets = async (mode: 'auto' | 'manual') => {
    // jsdom (tests) has no print dialog.
    if (!target || target.returnId || navigator.userAgent.includes('jsdom')) return;
    const type = receipt.data?.orderType;
    if (mode === 'auto' && (kitchenScreen || (type !== 'TAKEAWAY' && type !== 'DELIVERY'))) return;
    if (mode === 'auto' && target.newForKitchen === false) return;
    if (!canViewKots) {
      if (mode === 'manual') toast.info(t('kot.noPermission'));
      return;
    }
    try {
      const ofOrder = (
        await api.kots.list(mode === 'manual' ? { includeCompleted: true } : {})
      ).filter((k) => k.orderId === target.orderId && k.kind === 'SEND');
      const kots = ofOrder.filter((k) => mode === 'manual' || !printedKots.has(k.id));
      if (mode === 'manual' && !kots.length) toast.info(t('kot.noneForOrder'));
      // Print (bill + KOT) on a takeaway / delivery with no ticket at all: the server makes one
      // only for items with a kitchen station at the location, so say so instead of nothing.
      if (mode === 'auto' && !ofOrder.length) toast.info(t('kot.noStation'));
      for (const kot of kots) {
        flushSync(() => setTicket({ kot, copy: printedKots.has(kot.id) }));
        window.print();
        printedKots.add(kot.id);
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      flushSync(() => setTicket(null));
    }
  };

  const doPrint = (done?: () => void, parts: PrintParts = 'bill') => {
    if (!target) return;
    if (parts === 'kot') {
      void printKitchenTickets('manual').finally(() => done?.());
      return;
    }
    print.mutate(
      { id: target.orderId, ...(target.returnId ? { returnId: target.returnId } : {}) },
      {
        onSuccess: async ({ printer, copy }) => {
          toast.success(t('receipt.sentToPrinter', { printer }));
          // Render the printed copy before the dialog opens; jsdom (tests) has no print dialog.
          flushSync(() => setPrinted({ orderId: target.orderId, copy }));
          if (!navigator.userAgent.includes('jsdom')) {
            window.print();
            if (parts === 'both') await printKitchenTickets('auto');
          }
          done?.();
        },
        onError: (e) => {
          toast.error(errorMessage(e));
          done?.();
        },
      },
    );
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
    if (!direct || !loaded || !target || directDone.current === target) return;
    directDone.current = target;
    doPrint(() => onOpenChange(false), direct);
  });
  useEffect(() => {
    if (direct && receipt.isError) {
      toast.error(errorMessage(receipt.error));
      onOpenChange(false);
    }
  }, [direct, receipt.isError, receipt.error, errorMessage, onOpenChange]);

  return (
    <>
      <ResponsiveDialog
        open={!!target && !direct}
        onOpenChange={onOpenChange}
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
              <Button size="pos" onClick={onNewSale}>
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
        createPortal(
          <div data-print-root="receipt" className="hidden print:block">
            {ticket ? (
              <KotTicket
                kot={ticket.kot}
                copy={ticket.copy}
                customer={
                  receipt.data?.customer
                    ? [
                        receipt.data.customer.name,
                        receipt.data.customer.phone && formatPhone(receipt.data.customer.phone),
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : null
                }
                print
              />
            ) : (
              <ReceiptView receipt={data} print />
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
