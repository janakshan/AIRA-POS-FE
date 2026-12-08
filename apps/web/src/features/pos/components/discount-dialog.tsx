import type { AdjustmentMode, CreateAdjustmentRequest } from '@rbp/types';
import { ArrowLeftIcon, XIcon } from 'lucide-react';
import {
  Button,
  ButtonGroup,
  FilterChip,
  NumericKeypad,
  RadioGroup,
  RadioGroupItem,
  ResponsiveDialog,
  toast,
} from '@rbp/ui';
import { formatMoney, parseMoney } from '@rbp/utils';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { useErrorMessage } from '@/components/use-error-message';
import { useLocalizedName } from '@/features/catalog/lib/localized-name';
import { useCreateAdjustment, usePosSettings, usePromotions } from '../api/queries';
import type { CartView } from '../hooks/use-cart';
import { useRemoveAdjustment } from '../hooks/use-remove-adjustment';
import type { ApprovalResult } from '../store/approval-prompt-store';
import { ApprovalPanel } from './approval-dialog';

type Tab = 'PERCENT' | 'FIXED' | 'PROMOTION';

export interface DiscountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cart: CartView;
  /** Item the dialog was opened from (item-level); null = whole bill. */
  productId: string | null;
}

const PERCENT_PRESETS = [5, 10, 15, 20];

/**
 * POS-004 Discount (REQ-485…491): percentage / fixed amount / promotion, on the whole bill or one
 * item. A manager PIN + reason is required; the server approves and audits it before it applies.
 */
export function DiscountDialog({ open, onOpenChange, cart, productId }: DiscountDialogProps) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const nameOf = useLocalizedName();
  const errorMessage = useErrorMessage();
  const settings = usePosSettings();
  const promotions = usePromotions();
  const create = useCreateAdjustment();
  const { remove, pending: removing } = useRemoveAdjustment(cart);
  // A-369: what's already given, each with Remove. An approved discount is never edited, only
  // voided (audited); changing one = remove it, then give the new one here.
  const given = cart.adjustments.filter((a) => a.kind === 'DISCOUNT' && a.status === 'ACTIVE');
  // A-407: the line a product's discount goes on (its table line when it's also a parcel).
  const ownLine = (productId: string) =>
    cart.lines.find((x) => x.productId === productId && !x.sharedAdjustments);
  const givenOn = (productId?: string) => {
    const l = productId ? ownLine(productId) : undefined;
    return l ? nameOf(l.product ?? l.snapshot) : t('discount.wholeBill');
  };
  const [tab, setTab] = useState<Tab>('PERCENT');
  const [entry, setEntry] = useState('');
  const [promotionCode, setPromotionCode] = useState<string | null>(null);
  const [target, setTarget] = useState<string>('ORDER');
  /** A-368: choose the discount, then Why + PIN in the same box; the PIN's last digit applies it. */
  const [approving, setApproving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Starts closed, so a dialog mounted already open (WhenOpen) is set up as on any opening.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTab('PERCENT');
      setEntry('');
      setPromotionCode(null);
      setTarget(productId ?? 'ORDER');
      setApproving(false);
    }
  }

  const currency = cart.totals?.total.currency ?? 'LKR';
  const scope = target === 'ORDER' ? 'ORDER' : 'LINE';
  const line = scope === 'LINE' ? ownLine(target) : undefined;
  const maxBps = settings.data?.maxDiscountBps ?? 5000;
  const promotion = promotions.data?.find((p) => p.code === promotionCode && p.scope === scope);

  // Mode + value of what would be applied.
  let mode: AdjustmentMode | null = null;
  let value = 0;
  if (tab === 'PROMOTION') {
    if (promotion) ({ mode, value } = promotion);
  } else if (entry) {
    mode = tab;
    value =
      tab === 'PERCENT'
        ? Math.round(Number(entry) * 100)
        : (() => {
            try {
              return parseMoney(entry, currency).amount;
            } catch {
              return 0;
            }
          })();
  }

  const preview =
    mode && value > 0
      ? cart.preview({
          id: 'preview',
          kind: 'DISCOUNT',
          scope,
          ...(line ? { productId: line.productId } : {}),
          mode,
          value,
          label: 'preview',
        })
      : null;
  const discountNow =
    (preview?.discountTotal.amount ?? 0) - (cart.totals?.discountTotal.amount ?? 0);
  const targetNet =
    scope === 'LINE'
      ? (line?.netTotal.amount ?? 0)
      : (cart.totals?.lines.reduce((s, l) => s + l.net.amount, 0) ?? 0);

  let error: string | null = null;
  if (mode === 'PERCENT' && tab !== 'PROMOTION' && value > maxBps) {
    error = t('discount.tooHigh', { max: `${maxBps / 100}%` });
  } else if (mode === 'FIXED' && value > targetNet) {
    error = t('discount.tooMuch', {
      target: scope === 'LINE' ? t('discount.scopeLINE') : t('discount.scopeORDER'),
    });
  }
  const canApply = !!preview && discountNow > 0 && !error && !create.isPending;

  // The item after this discount: its own discounts only, not a share of the bill's (A-367).
  const previewLine = preview?.lines.find((l) => l.productId === line?.productId);
  const lineAfter = previewLine?.itemNet ?? previewLine?.net;
  const targetLabel = line
    ? t('discount.item', { name: nameOf(line.product ?? line.snapshot), quantity: line.quantity })
    : t('discount.wholeBill');
  const discountText = `−${formatMoney({ amount: discountNow, currency }, locale)}`;

  const apply = ({ verification }: ApprovalResult) => {
    if (!mode) return;
    const body: CreateAdjustmentRequest = {
      kind: 'DISCOUNT',
      scope,
      ...(line ? { productId: line.productId } : {}),
      ...(tab === 'PROMOTION' && promotion ? { promotionCode: promotion.code } : { mode, value }),
      verification,
    };
    create.mutate(body, {
      onSuccess: (adjustment) => {
        cart.addAdjustment(adjustment);
        toast.success(
          t('discount.approved', {
            label: adjustment.label,
            name: adjustment.approvedBy?.fullName ?? '',
          }),
        );
        onOpenChange(false);
      },
      onError: (e) => {
        toast.error(errorMessage(e));
        // The PIN is used up: a fresh one for another try.
        setAttempt((n) => n + 1);
      },
    });
  };

  const scopePromotions = promotions.data?.filter((p) => p.scope === scope) ?? [];

  if (approving && preview) {
    return (
      <ResponsiveDialog
        open={open}
        onOpenChange={onOpenChange}
        title={t('discount.approveTitle', { discount: discountText })}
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
          request={{ action: 'pos.discount.apply', title: t('discount.title') }}
          onDone={apply}
          busy={create.isPending}
        >
          <div className="rounded-xl bg-muted/60 px-4 py-3">
            <p className="font-semibold">
              {targetLabel} · {discountText}
            </p>
            <p className="text-sm text-muted-foreground">
              {scope === 'LINE'
                ? t('discount.previewItem', {
                    discount: formatMoney({ amount: discountNow, currency }, locale),
                    net: formatMoney(lineAfter ?? { amount: 0, currency }, locale),
                  })
                : t('discount.preview', {
                    discount: formatMoney({ amount: discountNow, currency }, locale),
                    total: formatMoney(preview.total, locale),
                  })}
            </p>
          </div>
        </ApprovalPanel>
      </ResponsiveDialog>
    );
  }

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('discount.title')}
      closeLabel={t('closeSale')}
      size="lg"
      footer={
        <Button
          size="pos"
          className="w-full sm:w-auto"
          disabled={!canApply}
          onClick={() => setApproving(true)}
        >
          {t('discount.next')}
        </Button>
      }
    >
      <div data-screen-id="POS-004" className="grid gap-5 md:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-4">
          {given.length > 0 && (
            <section aria-labelledby="discount-given" className="space-y-2">
              <h3 id="discount-given" className="text-sm font-medium">
                {t('discount.given')}
              </h3>
              <ul className="space-y-1.5">
                {given.map((a) => (
                  <li
                    key={a.id}
                    className="flex min-h-touch items-center gap-3 rounded-lg border border-status-success/40 bg-status-success/10 px-3 py-1.5"
                  >
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="block font-semibold">{a.label}</span>
                      <span className="block text-muted-foreground">
                        {givenOn(a.scope === 'LINE' ? a.productId : undefined)}
                      </span>
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="border-destructive/60 text-destructive"
                      disabled={removing}
                      aria-label={t('discount.remove', { label: a.label })}
                      onClick={() => void remove(a)}
                    >
                      <XIcon aria-hidden /> {t('discount.removeShort')}
                    </Button>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">{t('discount.changeHint')}</p>
            </section>
          )}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('discount.target')}</legend>
            <RadioGroup
              value={target}
              onValueChange={(v) => {
                setTarget(v);
                setPromotionCode(null);
              }}
              className="grid gap-2"
            >
              {[
                { id: 'ORDER', label: t('discount.wholeBill') },
                // A-407: an item discount is per product and goes on its table line, so a
                // parcel line of a dish also on the table isn't offered; with parcels on the
                // bill, each item says which part it is.
                ...cart.lines
                  .filter((l) => l.product && !l.sharedAdjustments)
                  .map((l) => {
                    const item = {
                      name: nameOf(l.product ?? l.snapshot),
                      quantity: l.quantity,
                    };
                    return {
                      id: l.productId,
                      label: cart.parcels
                        ? t('discount.itemPart', {
                            ...item,
                            part: l.parcel ? t('parcel.badge') : t('parcel.table'),
                          })
                        : t('discount.item', item),
                    };
                  }),
              ].map((o) => (
                <label
                  key={o.id}
                  className="flex min-h-touch cursor-pointer items-center gap-3 rounded-lg border px-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5"
                >
                  <RadioGroupItem value={o.id} />
                  <span className="text-sm font-medium">{o.label}</span>
                </label>
              ))}
            </RadioGroup>
          </fieldset>

          <ButtonGroup aria-label={t('discount.title')} className="w-full [&>*]:flex-1">
            {(['PERCENT', 'FIXED', 'PROMOTION'] as const).map((k) => (
              <Button
                key={k}
                variant={tab === k ? 'default' : 'outline'}
                aria-pressed={tab === k}
                onClick={() => {
                  setTab(k);
                  setEntry('');
                }}
              >
                {t(
                  k === 'PERCENT'
                    ? 'discount.percent'
                    : k === 'FIXED'
                      ? 'discount.amount'
                      : 'discount.promotion',
                )}
              </Button>
            ))}
          </ButtonGroup>

          {tab === 'PROMOTION' ? (
            scopePromotions.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('discount.noPromotions', { scope: t(`discount.scope${scope}`) })}
              </p>
            ) : (
              <RadioGroup
                value={promotionCode ?? ''}
                onValueChange={setPromotionCode}
                className="grid gap-2"
              >
                {scopePromotions.map((p) => (
                  <label
                    key={p.code}
                    className="flex min-h-touch-pos cursor-pointer items-center gap-3 rounded-lg border px-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5"
                  >
                    <RadioGroupItem value={p.code} />
                    <span className="flex-1 font-medium">{p.name}</span>
                    <span className="text-sm text-muted-foreground tabular">
                      {p.mode === 'PERCENT'
                        ? `${p.value / 100}%`
                        : formatMoney({ amount: p.value, currency }, locale)}
                    </span>
                  </label>
                ))}
              </RadioGroup>
            )
          ) : tab === 'PERCENT' ? (
            <div className="flex flex-wrap gap-2">
              {PERCENT_PRESETS.map((p) => (
                <FilterChip
                  key={p}
                  active={entry === String(p)}
                  onClick={() => setEntry(String(p))}
                >
                  {p}%
                </FilterChip>
              ))}
            </div>
          ) : null}

          <div aria-live="polite" className="min-h-12 rounded-lg bg-muted/50 px-3 py-2 text-sm">
            {error ? (
              <p className="font-medium text-destructive">{error}</p>
            ) : preview && discountNow > 0 ? (
              <p className="font-medium">
                {scope === 'LINE'
                  ? t('discount.previewItem', {
                      discount: formatMoney({ amount: discountNow, currency }, locale),
                      net: formatMoney(lineAfter ?? { amount: 0, currency }, locale),
                    })
                  : t('discount.preview', {
                      discount: formatMoney({ amount: discountNow, currency }, locale),
                      total: formatMoney(preview.total, locale),
                    })}
              </p>
            ) : null}
          </div>
        </div>

        {tab !== 'PROMOTION' && (
          <NumericKeypad
            value={entry}
            onChange={setEntry}
            mode={tab === 'PERCENT' ? 'integer' : 'decimal'}
            maxLength={tab === 'PERCENT' ? 3 : 8}
            label={t(tab === 'PERCENT' ? 'discount.percentLabel' : 'discount.amountLabel')}
            display={
              tab === 'PERCENT'
                ? `${entry || '0'}%`
                : formatMoney({ amount: value, currency }, locale)
            }
          />
        )}
      </div>
    </ResponsiveDialog>
  );
}
