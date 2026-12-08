import type { ChargeCode, CreateAdjustmentRequest, SaleAdjustment } from '@rbp/types';
import {
  Button,
  FilterChip,
  Input,
  NumericKeypad,
  RadioGroup,
  RadioGroupItem,
  ResponsiveDialog,
  Skeleton,
  toast,
} from '@rbp/ui';
import { formatMoney, parseMoney } from '@rbp/utils';
import { ArrowLeftIcon, XIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { useErrorMessage } from '@/components/use-error-message';
import { useChargeTypes, useCreateAdjustment } from '../api/queries';
import type { CartView } from '../hooks/use-cart';
import { useRemoveAdjustment } from '../hooks/use-remove-adjustment';
import type { ApprovalResult } from '../store/approval-prompt-store';
import { ApprovalPanel } from './approval-dialog';

export interface ChargeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cart: CartView;
}

const pct = (bps: number) => `${bps / 100}%`;

/** A service charge can't be more than the bill itself. */
const MAX_RATE_BPS = 10000;

/**
 * POS-005 Charges (REQ-463…483), laid out like Discount (A-396): what's on the sale with Remove,
 * then pick a charge, its amount (default chip or keypad) and see the new total. A default
 * delivery/packaging/other amount adds straight away; anything else goes to Why + PIN in the same
 * box, and the PIN's last digit applies it. The server approves and audits every change.
 */
export function ChargeDialog({ open, onOpenChange, cart }: ChargeDialogProps) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const errorMessage = useErrorMessage();
  const types = useChargeTypes();
  const create = useCreateAdjustment();
  const { remove, pending: removing } = useRemoveAdjustment(cart);
  const labelId = useId();

  const [code, setCode] = useState<ChargeCode | null>(null);
  /** A chip's value (bps or minor units); null = whatever is typed on the keypad. */
  const [preset, setPreset] = useState<number | null>(null);
  const [entry, setEntry] = useState('');
  const [otherLabel, setOtherLabel] = useState('');
  const [approving, setApproving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const reset = (next: ChargeCode | null) => {
    setCode(next);
    setPreset(null);
    setEntry('');
    setOtherLabel('');
    setApproving(false);
  };

  // Starts closed, so a dialog mounted already open (WhenOpen) is set up as on any opening.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) reset(null);
  }

  const currency = cart.totals?.total.currency ?? 'LKR';
  const money = (amount: number) => formatMoney({ amount, currency }, locale);
  const serviceOverride = cart.adjustments.find((a) => a.chargeCode === 'SERVICE');
  const applied = cart.adjustments.filter((a) => a.kind === 'CHARGE' && a.chargeCode !== 'SERVICE');
  /**
   * A fixed charge (Delivery, Packaging) already on the sale — added by hand or by itself on a
   * delivery (A-278) — isn't offered again: a second tap would charge the customer twice.
   * Remove it under "On this sale" to change it. Other charges can carry their own labels.
   */
  const alreadyOn = (c: ChargeCode) =>
    c !== 'SERVICE' && c !== 'OTHER' && applied.some((a) => a.chargeCode === c);
  const type = types.data?.find((c) => c.code === code && !alreadyOn(c.code));
  const isRate = type?.mode === 'PERCENT';
  const isService = type?.code === 'SERVICE';
  const currentRate = cart.totals?.serviceChargeBps ?? 0;

  const choose = (next: ChargeCode) => {
    reset(next);
    const chosen = types.data?.find((c) => c.code === next);
    // Pre-pick the usual amount, so a default charge is one tap + Add.
    if (chosen && chosen.code !== 'SERVICE' && chosen.defaultValue !== null) {
      setPreset(chosen.defaultValue);
    }
  };

  const typed = (() => {
    if (!entry) return null;
    if (isRate) return Math.round(Number(entry) * 100);
    try {
      return parseMoney(entry, currency).amount;
    } catch {
      return null;
    }
  })();
  const value = preset ?? typed;

  // A service charge is only worked out on items marked "Service charge applies" here: with none
  // on the sale any rate comes to nothing, so say so instead of adding an empty charge (A-396).
  const noServiceItems =
    isService &&
    (cart.preview({
      id: 'probe',
      kind: 'CHARGE',
      scope: 'ORDER',
      mode: 'PERCENT',
      value: MAX_RATE_BPS,
      chargeCode: 'SERVICE',
      label: 'probe',
    })?.serviceCharge.amount ?? 0) === 0;

  let error: string | null = null;
  if (type && value !== null) {
    if (noServiceItems && value > 0) {
      error = t('charge.noServiceItems');
    } else if (isRate && value > MAX_RATE_BPS) {
      error = t('charge.rateTooHigh', { max: pct(MAX_RATE_BPS) });
    } else if (isService && value === 0 && !type.automatic) {
      // A-395: 0% on a per-sale service charge is just "not added".
      error = t('charge.rateZero');
    } else if (isService && value === currentRate) {
      error = t('charge.sameRate');
    }
  }
  const needsLabel = type?.code === 'OTHER' && !otherLabel.trim();
  const valid =
    !!type && value !== null && (value > 0 || (isService && value === 0)) && !error && !needsLabel;
  // Only a non-service charge at its usual amount skips the PIN (mirrors the API).
  const needsPin = isService || preset === null || preset !== type?.defaultValue;

  const label = type?.code === 'OTHER' ? otherLabel.trim() : (type?.name ?? '');
  const preview =
    valid && type && value !== null
      ? cart.preview({
          id: 'preview',
          kind: 'CHARGE',
          scope: 'ORDER',
          mode: type.mode,
          value,
          chargeCode: type.code,
          label,
        })
      : null;
  const amountText = !type || value === null ? '' : isRate ? pct(value) : money(value);
  const previewText = preview
    ? isService
      ? value === 0
        ? t('charge.previewWaive', { total: formatMoney(preview.total, locale) })
        : t('charge.previewService', {
            rate: amountText,
            amount: formatMoney(preview.serviceCharge, locale),
            total: formatMoney(preview.total, locale),
          })
      : t('charge.preview', {
          label,
          amount: formatMoney(
            {
              amount: preview.total.amount - (cart.totals?.total.amount ?? 0),
              currency,
            },
            locale,
          ),
          total: formatMoney(preview.total, locale),
        })
    : null;
  const summary = isService && value === 0 ? t('charge.waivedTitle') : `${label} · ${amountText}`;

  const submit = (approval?: ApprovalResult) => {
    if (!type || value === null) return;
    const body: CreateAdjustmentRequest = {
      kind: 'CHARGE',
      scope: 'ORDER',
      chargeCode: type.code,
      mode: type.mode,
      value,
      ...(type.code === 'OTHER' ? { label } : {}),
      ...(approval ? { verification: approval.verification } : {}),
    };
    create.mutate(body, {
      onSuccess: (adjustment) => {
        cart.addAdjustment(adjustment);
        toast.success(t('charge.added', { label: adjustment.label }));
        onOpenChange(false);
      },
      onError: (e) => {
        toast.error(errorMessage(e));
        // The PIN is used up: a fresh one for another try.
        setAttempt((n) => n + 1);
      },
    });
  };

  if (approving && preview) {
    return (
      <ResponsiveDialog
        open={open}
        onOpenChange={onOpenChange}
        title={summary}
        closeLabel={t('closeSale')}
        size="xl"
        footer={
          <Button
            variant="outline"
            size="pos"
            className="w-full sm:w-auto"
            disabled={create.isPending}
            onClick={() => setApproving(false)}
          >
            <ArrowLeftIcon aria-hidden /> {t('discount.back')}
          </Button>
        }
      >
        <ApprovalPanel
          key={attempt}
          request={{ action: 'pos.charge.manage', title: t('charge.title') }}
          onDone={submit}
          busy={create.isPending}
        >
          <div className="rounded-xl bg-muted/60 px-4 py-3">
            <p className="font-semibold">{summary}</p>
            <p className="text-sm text-muted-foreground">{previewText}</p>
          </div>
        </ApprovalPanel>
      </ResponsiveDialog>
    );
  }

  /** What the card says about each charge right now. */
  const status = (c: NonNullable<typeof type>) => {
    if (c.code === 'SERVICE') {
      if (serviceOverride) {
        return serviceOverride.value === 0
          ? t('charge.waived')
          : t('charge.rate', { rate: pct(serviceOverride.value) });
      }
      return c.automatic
        ? t('charge.automatic', { rate: pct(c.defaultValue ?? 0) })
        : t('charge.notAdded');
    }
    if (c.defaultValue === null) return '';
    return c.mode === 'PERCENT' ? pct(c.defaultValue) : money(c.defaultValue);
  };

  const removeLabel = (a: SaleAdjustment) => {
    const service = types.data?.find((c) => c.code === 'SERVICE');
    if (a.chargeCode !== 'SERVICE') return t('discount.removeShort');
    if (service?.automatic) return t('charge.restore', { rate: pct(service.defaultValue ?? 0) });
    return a.value === 0 ? t('charge.undoWaive') : t('discount.removeShort');
  };
  const onSale = [...(serviceOverride ? [serviceOverride] : []), ...applied];

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('charge.title')}
      description={t('charge.description')}
      closeLabel={t('closeSale')}
      size="lg"
      footer={
        <Button
          size="pos"
          className="w-full sm:w-auto"
          disabled={!preview || create.isPending}
          loading={!needsPin && create.isPending}
          onClick={() => (needsPin ? setApproving(true) : submit())}
        >
          {needsPin ? t('discount.next') : t('charge.add', { amount: amountText })}
        </Button>
      }
    >
      <div data-screen-id="POS-005" className="grid gap-5 md:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-4">
          {onSale.length > 0 && (
            <section aria-labelledby="charges-applied" className="space-y-2">
              <h3 id="charges-applied" className="text-sm font-medium">
                {t('charge.applied')}
              </h3>
              <ul className="space-y-1.5">
                {onSale.map((a) => {
                  const isOverride = a.chargeCode === 'SERVICE';
                  const amount = isOverride
                    ? a.value === 0
                      ? t('charge.waived')
                      : formatMoney(cart.totals?.serviceCharge ?? { amount: 0, currency }, locale)
                    : cart.totals?.charges.find((c) => c.id === a.id)?.amount;
                  return (
                    <li
                      key={a.id}
                      className="flex min-h-touch items-center gap-3 rounded-lg border px-3 py-1.5"
                    >
                      <span className="min-w-0 flex-1 text-sm font-semibold">
                        {isOverride && a.value !== 0
                          ? t('charge.serviceRow', { rate: pct(a.value) })
                          : a.label}
                      </span>
                      <span className="text-sm text-muted-foreground tabular">
                        {typeof amount === 'string'
                          ? amount
                          : amount
                            ? formatMoney(amount, locale)
                            : ''}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        className="border-destructive/60 text-destructive"
                        disabled={removing}
                        aria-label={t('charge.remove', { label: a.label })}
                        onClick={() => void remove(a)}
                      >
                        <XIcon aria-hidden /> {removeLabel(a)}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('charge.pick')}</legend>
            {types.isPending ? (
              <Skeleton className="h-40" />
            ) : (
              <RadioGroup
                value={code ?? ''}
                onValueChange={(v) => choose(v as ChargeCode)}
                className="grid gap-2"
              >
                {types.data?.map((c) => {
                  const on = alreadyOn(c.code);
                  return (
                    <label
                      key={c.code}
                      className="flex min-h-touch-pos cursor-pointer items-center gap-3 rounded-lg border px-3 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5"
                    >
                      <RadioGroupItem value={c.code} disabled={on} />
                      <span className="flex-1 font-medium">{c.name}</span>
                      <span className="text-sm text-muted-foreground tabular">
                        {on ? t('charge.applied') : status(c)}
                      </span>
                    </label>
                  );
                })}
              </RadioGroup>
            )}
          </fieldset>

          {type && (
            <div className="flex flex-wrap gap-2">
              {type.defaultValue !== null && !(isService && type.defaultValue === currentRate) && (
                <FilterChip
                  active={preset === type.defaultValue}
                  onClick={() => {
                    setPreset(type.defaultValue);
                    setEntry('');
                  }}
                >
                  {isRate ? pct(type.defaultValue) : money(type.defaultValue)}
                </FilterChip>
              )}
              {isService && type.automatic && currentRate !== 0 && (
                <FilterChip
                  active={preset === 0}
                  onClick={() => {
                    setPreset(0);
                    setEntry('');
                  }}
                >
                  {t('charge.waive')}
                </FilterChip>
              )}
            </div>
          )}

          {type?.code === 'OTHER' && (
            <div className="space-y-1.5">
              <label htmlFor={labelId} className="text-sm font-medium">
                {t('charge.otherLabel')}
              </label>
              <Input
                id={labelId}
                value={otherLabel}
                maxLength={40}
                onChange={(e) => setOtherLabel(e.target.value)}
                placeholder={t('charge.otherPlaceholder')}
              />
            </div>
          )}

          {type && (
            <div aria-live="polite" className="min-h-12 rounded-lg bg-muted/50 px-3 py-2 text-sm">
              {error ? (
                <p className="font-medium text-destructive">{error}</p>
              ) : previewText ? (
                <p className="font-medium">{previewText}</p>
              ) : (
                <p className="text-muted-foreground">
                  {t(isRate ? 'charge.enterRate' : 'charge.enterAmount')}
                </p>
              )}
            </div>
          )}
        </div>

        {type ? (
          <NumericKeypad
            value={entry}
            onChange={(v) => {
              setEntry(v);
              setPreset(null);
            }}
            mode={isRate ? 'integer' : 'decimal'}
            maxLength={isRate ? 3 : 8}
            label={t(isRate ? 'charge.ratePercent' : 'charge.amount')}
            display={isRate ? `${value === null ? 0 : value / 100}%` : money(value ?? 0)}
          />
        ) : (
          <p className="hidden self-center text-center text-sm text-muted-foreground md:block">
            {t('charge.pickHint')}
          </p>
        )}
      </div>
    </ResponsiveDialog>
  );
}
