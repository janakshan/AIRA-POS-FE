import type { Kot } from '@rbp/types';
import { toast } from '@rbp/ui';
import { useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useKitchenScreen } from '@/features/restaurant/hooks/use-kitchen-screen';
import { recordKotPrint } from '../lib/printed-kots';
import { KotTicket } from './kot-ticket';

/**
 * Prints kitchen tickets, one print job per station (own cut), and remembers them as printed on
 * this till. Render `printCopy` once: it's what the printer gets (same 80mm rules as the receipt,
 * styles.css). `printAtTill` is for tickets the till prints by itself: it does nothing when the
 * kitchen works from the kitchen screen (SET-001, A-389), where the tickets already show.
 */
export function useKotPrinter() {
  const { t } = useTranslation('pos');
  const kitchenScreen = useKitchenScreen();
  // The ticket being printed (the print copy shows it).
  const [ticket, setTicket] = useState<{
    kot: Kot;
    customer: string | null;
    copy: boolean;
  } | null>(null);

  /** `customer`: who it's for, printed under the headline (e.g. a phone order's name · phone). */
  const print = (kots: Kot[], customer: string | null = null) => {
    if (!kots.length) return;
    try {
      for (const kot of kots) {
        // A ticket printed before (on any till, A-408) says COPY: the kitchen has it already.
        const copy = recordKotPrint(kot);
        flushSync(() => setTicket({ kot, customer, copy }));
        // jsdom (tests) has no print dialog.
        if (!navigator.userAgent.includes('jsdom')) window.print();
      }
      toast.success(t('kot.printPrompt.printed', { count: kots.length }));
    } finally {
      flushSync(() => setTicket(null));
    }
  };

  const printAtTill = (kots: Kot[], customer: string | null = null) => {
    if (!kitchenScreen) print(kots, customer);
  };

  const printCopy =
    ticket &&
    createPortal(
      <div data-print-root="receipt" className="hidden print:block">
        <KotTicket kot={ticket.kot} customer={ticket.customer} copy={ticket.copy} print />
      </div>,
      document.body,
    );

  return { print, printAtTill, kitchenScreen, printCopy };
}
