import type { Kot } from '@rbp/types';
import { Button, ResponsiveDialog, toast } from '@rbp/ui';
import { PrinterIcon } from 'lucide-react';
import { useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { printedKots } from '../lib/printed-kots';
import { KotTicket } from './kot-ticket';

/**
 * Asked right after an order is added to its table (A-314): print the kitchen tickets it just
 * created, one print job per station, or skip. Either way `onDone` carries on.
 */
export function KotPrintPrompt({
  kots,
  tableName,
  onDone,
}: {
  kots: Kot[] | null;
  tableName?: string | null;
  onDone: () => void;
}) {
  const { t } = useTranslation('pos');
  // The ticket being printed (the print copy shows it).
  const [ticket, setTicket] = useState<Kot | null>(null);

  const printAll = () => {
    if (!kots) return;
    try {
      for (const kot of kots) {
        flushSync(() => setTicket(kot));
        // jsdom (tests) has no print dialog.
        if (!navigator.userAgent.includes('jsdom')) window.print();
        printedKots.add(kot.id);
      }
      toast.success(t('kot.printPrompt.printed', { count: kots.length }));
    } finally {
      flushSync(() => setTicket(null));
    }
    onDone();
  };

  return (
    <>
      <ResponsiveDialog
        open={!!kots}
        onOpenChange={(open) => !open && onDone()}
        title={t('kot.printPrompt.title')}
        description={t('kot.printPrompt.description', {
          count: kots?.length ?? 0,
          table: tableName ?? '',
        })}
        closeLabel={t('receipt.close')}
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="pos" onClick={onDone}>
              {t('kot.printPrompt.skip')}
            </Button>
            <Button size="pos" autoFocus onClick={printAll}>
              <PrinterIcon /> {t('kot.printPrompt.print')}
            </Button>
          </>
        }
      >
        <ul className="space-y-1 text-base">
          {kots?.map((k) => (
            <li key={k.id} className="flex justify-between gap-2 rounded-md bg-muted px-3 py-2">
              <span className="font-semibold">
                {k.number} · {k.stationName}
              </span>
              <span className="text-muted-foreground tabular">
                {t('items', { count: k.items.reduce((n, i) => n + i.quantity, 0) })}
              </span>
            </li>
          ))}
        </ul>
      </ResponsiveDialog>
      {/* What the printer gets (same 80mm print rules as the receipt, styles.css). */}
      {ticket &&
        createPortal(
          <div data-print-root="receipt" className="hidden print:block">
            <KotTicket kot={ticket} print />
          </div>,
          document.body,
        )}
    </>
  );
}
