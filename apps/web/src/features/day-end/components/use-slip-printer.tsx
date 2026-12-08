import { type ReactNode, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';

/**
 * Prints an 80 mm slip (X / Z report) the way receipts and kitchen tickets print: its own copy at
 * the end of <body> under `data-print-root="receipt"`, so only it prints, from the top of the
 * page, as wide as the paper (styles.css). Render `printCopy` once.
 */
export function useSlipPrinter() {
  const [slip, setSlip] = useState<ReactNode>(null);

  const print = (node: ReactNode) => {
    try {
      flushSync(() => setSlip(node));
      // jsdom (tests) has no print dialog.
      if (!navigator.userAgent.includes('jsdom')) window.print();
    } finally {
      flushSync(() => setSlip(null));
    }
  };

  const printCopy =
    slip &&
    createPortal(
      <div data-print-root="receipt" className="hidden print:block">
        {slip}
      </div>,
      document.body,
    );

  return { print, printCopy };
}
