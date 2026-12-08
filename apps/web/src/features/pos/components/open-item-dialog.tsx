import type { CurrencyCode, TaxMode } from '@rbp/types';
import {
  Button,
  Input,
  NumericKeypad,
  RadioGroup,
  RadioGroupItem,
  ResponsiveDialog,
} from '@rbp/ui';
import { formatMoney, parseMoney } from '@rbp/utils';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { useAccess } from '@/features/auth/hooks/use-access';
import { useKitchenStations } from '@/features/catalog/api/queries';
import { useSessionStore } from '@/stores/session-store';
import { OPEN_ITEM_NAME_MAX } from '../lib/open-item';
import type { OpenItemDraft } from '../store/cart-store';

const TAX_MODES: TaxMode[] = ['INCLUSIVE', 'EXCLUSIVE'];

/**
 * A-418 open item: something not in the catalogue (a cake to order, a new item not set up yet),
 * sold with a typed name and price. Needs `pos.openItem`; no stock moves for it. It goes to the
 * kitchen only when a station is chosen (shops with kitchen tickets).
 */
export function OpenItemDialog({
  open,
  onOpenChange,
  currency,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currency: CurrencyCode;
  onAdd: (item: OpenItemDraft) => void;
}) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const nameId = useId();
  const [name, setName] = useState('');
  const [entry, setEntry] = useState('');
  const [taxMode, setTaxMode] = useState<TaxMode>('INCLUSIVE');
  const [stationId, setStationId] = useState('');
  const { hasFeature } = useAccess();
  const locationId = useSessionStore((s) => s.locationId);
  const kot = hasFeature('KOT');
  const stations = useKitchenStations(kot ? locationId : null).data ?? [];
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName('');
      setEntry('');
      setTaxMode('INCLUSIVE');
      setStationId('');
    }
  }

  const price = (() => {
    try {
      return entry ? parseMoney(entry, currency).amount : 0;
    } catch {
      return 0;
    }
  })();
  const valid = name.trim().length > 0 && price > 0;

  const add = () => {
    if (!valid) return;
    onAdd({
      name: name.trim(),
      price: { amount: price, currency },
      taxMode,
      ...(stationId ? { stationId } : {}),
    });
    onOpenChange(false);
  };

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('openItem.title')}
      description={t('openItem.description')}
      closeLabel={t('closeSale')}
      footer={
        <Button size="pos" className="w-full sm:w-auto" disabled={!valid} onClick={add}>
          {t('openItem.add')}
        </Button>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <div className="space-y-1.5">
          <label htmlFor={nameId} className="text-sm font-medium">
            {t('openItem.name')}
          </label>
          <Input
            id={nameId}
            value={name}
            maxLength={OPEN_ITEM_NAME_MAX}
            autoComplete="off"
            onChange={(e) => setName(e.target.value)}
            placeholder={t('openItem.namePlaceholder')}
          />
        </div>
        <NumericKeypad
          value={entry}
          onChange={setEntry}
          mode="decimal"
          maxLength={9}
          label={t('openItem.price')}
          display={formatMoney({ amount: price, currency }, locale)}
        />
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('openItem.tax')}</legend>
          <RadioGroup
            value={taxMode}
            onValueChange={(v) => setTaxMode(v as TaxMode)}
            className="grid gap-2 sm:grid-cols-2"
          >
            {TAX_MODES.map((mode) => (
              <label
                key={mode}
                className="flex min-h-touch cursor-pointer items-center gap-3 rounded-lg border px-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5"
              >
                <RadioGroupItem value={mode} />
                <span className="text-sm font-medium">{t(`openItem.${mode}`)}</span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>
        {kot && stations.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('openItem.station')}</legend>
            <RadioGroup
              value={stationId || 'none'}
              onValueChange={(v) => setStationId(v === 'none' ? '' : v)}
              className="grid gap-2 sm:grid-cols-2"
            >
              {[{ id: 'none', name: t('openItem.noStation') }, ...stations].map((s) => (
                <label
                  key={s.id}
                  className="flex min-h-touch cursor-pointer items-center gap-3 rounded-lg border px-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5"
                >
                  <RadioGroupItem value={s.id} />
                  <span className="text-sm font-medium">{s.name}</span>
                </label>
              ))}
            </RadioGroup>
          </fieldset>
        )}
      </form>
    </ResponsiveDialog>
  );
}
