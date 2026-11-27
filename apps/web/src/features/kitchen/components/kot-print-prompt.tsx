import type { Kot } from '@rbp/types';
import { Button, ResponsiveDialog } from '@rbp/ui';
import { PrinterIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useKotPrinter } from './use-kot-printer';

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
  const printer = useKotPrinter();

  const printAll = () => {
    if (kots) printer.print(kots);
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
      {printer.printCopy}
    </>
  );
}
