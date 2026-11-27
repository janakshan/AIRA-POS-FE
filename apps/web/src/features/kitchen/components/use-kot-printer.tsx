import type { Kot } from '@rbp/types';
import { toast } from '@rbp/ui';
import { useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { printedKots } from '../lib/printed-kots';
import { KotTicket } from './kot-ticket';

/**
 * Prints kitchen tickets, one print job per station (own cut), and remembers them as printed on
 * this till. Render `printCopy` once: it's what the printer gets (same 80mm rules as the receipt,
 * styles.css).
 */
export function useKotPrinter() {
  const { t } = useTranslation('pos');
  // The ticket being printed (the print copy shows it).
  const [ticket, setTicket] = useState<{ kot: Kot; customer: string | null } | null>(null);

  /** `customer`: who it's for, printed under the headline (e.g. a phone order's name · phone). */
  const print = (kots: Kot[], customer: string | null = null) => {
    if (!kots.length) return;
    try {
      for (const kot of kots) {
        flushSync(() => setTicket({ kot, customer }));
        // jsdom (tests) has no print dialog.
        if (!navigator.userAgent.includes('jsdom')) window.print();
        printedKots.add(kot.id);
      }
      toast.success(t('kot.printPrompt.printed', { count: kots.length }));
    } finally {
      flushSync(() => setTicket(null));
    }
  };

  const printCopy =
    ticket &&
    createPortal(
      <div data-print-root="receipt" className="hidden print:block">
        <KotTicket kot={ticket.kot} customer={ticket.customer} print />
      </div>,
      document.body,
    );

  return { print, printCopy };
}
