import type { PreparedDisposition } from '@rbp/types';
import { Button, Card, CardContent, RadioCard, RadioGroup, ResponsiveDialog, toast } from '@rbp/ui';
import { ChefHatIcon, RecycleIcon, Trash2Icon, UtensilsIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/components/use-error-message';
import { foodDispositions } from '@/features/pos/lib/food-dispositions';
import { useKotDisposition } from '@/features/restaurant/api/queries';
import type { RemovedFoodEntry } from '../lib/removed-food';

const FOOD_ICON: Record<PreparedDisposition, ReactNode> = {
  NOT_PREPARED: <ChefHatIcon />,
  RESALE: <RecycleIcon />,
  WASTAGE: <Trash2Icon />,
  STAFF_MEAL: <UtensilsIcon />,
};

/** A-403: "Taken back from the kitchen": each removed item, what happened to it, and Change. */
export function RemovedFoodSection({
  entries,
  canChange,
  onChange,
}: {
  entries: RemovedFoodEntry[];
  canChange: boolean;
  onChange: (entry: RemovedFoodEntry) => void;
}) {
  const { t } = useTranslation('orders');
  return (
    <Card>
      <CardContent className="space-y-2">
        <h2 className="text-sm font-semibold">{t('detail.food.section')}</h2>
        <ul className="divide-y text-sm">
          {entries.map((e) => (
            <li key={e.itemId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="min-w-0 flex-1 font-medium">
                {t('detail.food.item', { qty: e.quantity, name: e.name })}
              </span>
              <span className="text-muted-foreground">{t(`pos:disposition.${e.disposition}`)}</span>
              {canChange && (
                <Button
                  variant="link"
                  size="sm"
                  className="h-auto p-0"
                  onClick={() => onChange(e)}
                  aria-label={t('detail.food.changeLabel', { name: e.name })}
                >
                  {t('detail.food.change')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

/**
 * A-403: correct what happened to removed food after the fact, e.g. when there is no kitchen
 * screen. Same call as the kitchen board (A-398); only the record changes, not stock.
 */
export function RemovedFoodDialog({
  entry,
  onOpenChange,
}: {
  entry: RemovedFoodEntry | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('orders');
  const errorMessage = useErrorMessage();
  const save = useKotDisposition();
  // Null until the user picks: the dialog starts on the entry's current choice.
  const [picked, setPicked] = useState<PreparedDisposition | null>(null);
  const food = picked ?? entry?.disposition ?? 'NOT_PREPARED';
  const close = () => {
    setPicked(null);
    onOpenChange(false);
  };

  const submit = () => {
    if (!entry) return;
    if (food === entry.disposition) {
      close();
      return;
    }
    save.mutate(
      { kotId: entry.kotId, itemId: entry.itemId, disposition: food },
      {
        onSuccess: () => {
          toast.success(t('detail.food.saved', { what: t(`pos:disposition.${food}`) }));
          close();
        },
        onError: (e) => toast.error(errorMessage(e)),
      },
    );
  };

  return (
    <ResponsiveDialog
      open={!!entry}
      onOpenChange={(o) => !o && !save.isPending && close()}
      title={entry ? t('detail.food.title', { qty: entry.quantity, name: entry.name }) : ''}
      description={t('detail.food.hint')}
      closeLabel={t('common:actions.close')}
      size="sm"
      footer={
        <Button size="pos" className="w-full sm:w-auto" loading={save.isPending} onClick={submit}>
          {t('detail.food.save')}
        </Button>
      }
    >
      <RadioGroup
        value={food}
        onValueChange={(v) => setPicked(v as PreparedDisposition)}
        aria-label={t('pos:disposition.label')}
        className="grid gap-2"
      >
        {foodDispositions(entry?.disposition).map((value) => (
          <RadioCard
            key={value}
            value={value}
            icon={FOOD_ICON[value]}
            title={t(`pos:disposition.${value}`)}
            description={t(`pos:disposition.${value}_hint`)}
            wrapDescription
          />
        ))}
      </RadioGroup>
    </ResponsiveDialog>
  );
}
