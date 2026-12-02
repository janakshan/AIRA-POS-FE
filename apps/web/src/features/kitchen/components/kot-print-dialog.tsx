import type { Kot } from '@rbp/types';
import { Button, ResponsiveDialog, toast } from '@rbp/ui';
import { PrinterIcon } from 'lucide-react';
import { useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { recordKotPrint } from '../lib/printed-kots';
import { KotTicket } from './kot-ticket';

/** KOT-004 print preview; Print sends the ticket to this terminal's printer (browser print). */
export function KotPrintDialog({
  kot,
  printerName,
  onOpenChange,
}: {
  kot: Kot | null;
  printerName: string | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('pos');
  // The printed paper says COPY when the ticket was printed before (A-408).
  const [copy, setCopy] = useState(false);
  return (
    <>
      <ResponsiveDialog
        open={!!kot}
        onOpenChange={onOpenChange}
        title={t('kot.previewTitle')}
        description={printerName ?? undefined}
        closeLabel={t('closeSale')}
        size="sm"
        footer={
          <Button
            size="pos"
            className="w-full sm:w-auto"
            onClick={() => {
              if (!kot) return;
              const printedBefore = recordKotPrint(kot);
              flushSync(() => setCopy(printedBefore));
              // jsdom (tests) has no print dialog.
              if (!navigator.userAgent.includes('jsdom')) window.print();
              toast.success(
                t('kot.printed', { number: kot?.number ?? '', printer: printerName ?? '' }),
              );
              onOpenChange(false);
            }}
          >
            <PrinterIcon /> {t('kot.printAgain')}
          </Button>
        }
      >
        {kot && (
          <div data-screen-id="KOT-004">
            <KotTicket kot={kot} />
          </div>
        )}
      </ResponsiveDialog>
      {/* What the printer gets (same 80mm print rules as the receipt, styles.css). */}
      {kot &&
        createPortal(
          <div data-print-root="receipt" className="hidden print:block">
            <KotTicket kot={kot} copy={copy} print />
          </div>,
          document.body,
        )}
    </>
  );
}
