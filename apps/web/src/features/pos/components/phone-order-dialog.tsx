import type { Customer } from '@rbp/types';
import {
  Button,
  Input,
  KeyGrid,
  PIN_KEYS,
  ResponsiveDialog,
  Skeleton,
  toast,
  TouchKeyboard,
} from '@rbp/ui';
import { cn, normalizePhone, plainPhone } from '@rbp/utils';
import { ChefHatIcon, PlusIcon, PrinterIcon, UserRoundCheckIcon, XIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/components/use-error-message';
import { useMediaQuery } from '@/lib/use-media-query';
import { useTouchKeyboard } from '@/lib/use-touch-keyboard';
import { useCreateCustomer, useCustomerByPhone } from '@/features/customers/api/queries';
import { useKitchenScreen } from '@/features/restaurant/hooks/use-kitchen-screen';
import type { DraftCustomer } from '../store/cart-store';
import { customerLabel, heldLabel, toDraft } from '../lib/draft-customer';
import { CustomerCard, NameResults } from './customer-selector-dialog';

/** What the phone order holds, shown beside the form so it can be read back to the caller. */
export interface PhoneOrderSummary {
  lines: { key: string; name: string; quantity: number; amount: string }[];
  /** Formatted bill total. */
  total: string;
  /** Units that go to the kitchen with this order. */
  kitchenUnits: number;
}

/** "0777593404" → "077 759 3404" as it's typed; an international "+…" number stays as typed. */

/**
 * Phone order (A-330, A-354): the caller's phone (keypad or keyboard, shown as 0777593404, no spaces: A-386) and
 * an optional name, beside the order being sent. A known number shows its customer to pick; an
 * unknown one is saved as a new customer when a name is given (ticked by default). Print KOT
 * holds the order under the number (and name), sends it to the kitchen and prints the KOT; with a
 * kitchen screen (A-389) the button is Send to kitchen and nothing prints. The
 * name sits beside the keypad so the keypad fits short tills. Enter sends, Esc closes.
 */
export function PhoneOrderDialog({
  open,
  onOpenChange,
  initialCustomer,
  summary,
  onConfirm,
  busy,
  resetKey,
}: {
  open: boolean;
  /**
   * A-375: what was typed stays when the box closes (the caller adds an item), and is cleared
   * only when this changes: a new sale.
   */
  resetKey: number;
  onOpenChange: (open: boolean) => void;
  /** The sale's customer, if one was picked already. */
  initialCustomer: DraftCustomer | null;
  summary: PhoneOrderSummary;
  onConfirm: (order: { label: string; customer: DraftCustomer | null }) => void;
  busy: boolean;
}) {
  const { t } = useTranslation('pos');
  const kitchenScreen = useKitchenScreen();
  const errorMessage = useErrorMessage();
  const phoneId = useId();
  const nameId = useId();
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [saveNew, setSaveNew] = useState(true);
  const [customer, setCustomer] = useState<DraftCustomer | null>(initialCustomer);
  // Which field the on-screen pad types into: the number pad for the phone, ABC for the name.
  const [typing, setTyping] = useState<'phone' | 'name'>('phone');
  const [lastKey, setLastKey] = useState(resetKey);
  if (resetKey !== lastKey) {
    setLastKey(resetKey);
    setPhone('');
    setName('');
    setSaveNew(true);
    setCustomer(initialCustomer);
    setTyping('phone');
  }
  // A customer picked on the sale since (Customer button) shows when the box opens again.
  // Starts closed, so a dialog mounted already open (WhenOpen) is set up as on any opening.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open && initialCustomer && !customer) setCustomer(initialCustomer);
  }
  // Tablets and touch PCs: our own pads (A-355). Phones keep their own keyboard.
  const wide = useMediaQuery('(min-width: 768px)');
  const pads = useTouchKeyboard() && wide;
  const abc = pads && typing === 'name' && !customer;

  const e164 = normalizePhone(phone);
  const lookup = useCustomerByPhone(e164 ? phone : '');
  const unknownNumber = !!e164 && !lookup.isPending && !lookup.data;
  const create = useCreateCustomer();
  const trimmedName = name.trim();

  const typePhone = (value: string) => setPhone(value.replace(/[^\d+]/g, '').slice(0, 15));
  const choose = (c: Customer) => {
    setCustomer(toDraft(c));
    setPhone('');
    setName('');
  };

  const confirm = async () => {
    if (busy || create.isPending) return;
    if (customer) return onConfirm({ label: heldLabel(customer), customer });
    // A new caller with a name: saved as a customer, so the number is found next time.
    if (unknownNumber && saveNew && trimmedName && e164) {
      try {
        const created = toDraft(await create.mutateAsync({ name: trimmedName, phone: e164 }));
        return onConfirm({ label: heldLabel(created), customer: created });
      } catch (e) {
        toast.error(errorMessage(e));
        return;
      }
    }
    const label = [phone, trimmedName].filter(Boolean).join(' · ');
    onConfirm({ label, customer: null });
  };

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('classic.phoneOrderTitle')}
      closeLabel={t('closeSale')}
      size="xl"
      footer={
        <>
          {/* The caller wants something else: back to the items, keeping what's typed (A-375). */}
          <Button
            variant="outline"
            size="pos"
            className="w-full sm:mr-auto sm:w-auto"
            disabled={busy || create.isPending}
            onClick={() => onOpenChange(false)}
          >
            <PlusIcon aria-hidden /> {t('classic.phoneAddMore')}
          </Button>
          <Button
            size="pos"
            className="w-full bg-classic-phone text-classic-phone-fg hover:bg-classic-phone/90 sm:w-auto"
            loading={busy || create.isPending}
            onClick={() => void confirm()}
          >
            {kitchenScreen ? (
              <>
                <ChefHatIcon aria-hidden /> {t('classic.phoneSendKitchen')}
              </>
            ) : (
              <>
                <PrinterIcon aria-hidden /> {t('classic.phonePrintKot')}
              </>
            )}
          </Button>
        </>
      }
    >
      <div className="grid gap-5 md:grid-cols-[18rem_minmax(0,1fr)]">
        <div className="space-y-3">
          {customer ? (
            <div className="flex items-center gap-3 rounded-xl border-2 border-primary bg-card p-3">
              <UserRoundCheckIcon className="size-6 shrink-0 text-primary" aria-hidden />
              <p className="min-w-0 flex-1 truncate font-semibold">{customerLabel(customer)}</p>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('classic.phoneOrderChangeCustomer')}
                onClick={() => setCustomer(null)}
              >
                <XIcon />
              </Button>
            </div>
          ) : (
            <>
              {/* Enter in either field sends the order. */}
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void confirm();
                }}
              >
                <div className="space-y-1.5">
                  <label htmlFor={phoneId} className="text-sm font-medium">
                    {t('classic.phoneOrderPhone')}
                  </label>
                  <Input
                    id={phoneId}
                    value={phone}
                    // With our pads showing, the till's own keyboard stays down.
                    inputMode={pads ? 'none' : 'tel'}
                    onFocus={() => setTyping('phone')}
                    autoFocus
                    autoComplete="off"
                    onChange={(e) => typePhone(e.target.value)}
                    placeholder="077 123 4567"
                    className="h-touch-pos text-2xl font-semibold tracking-wide tabular"
                  />
                  {/* A hint, never a block: some callers give a landline or a foreign number. */}
                  {phone.replace(/\D/g, '').length >= 10 && !e164 && (
                    <p className="text-sm text-muted-foreground">{t('classic.phoneDigitsHint')}</p>
                  )}
                </div>
                <button type="submit" className="sr-only" tabIndex={-1}>
                  {t('classic.phoneOrderConfirm')}
                </button>
              </form>
              {/* The keypad types the phone; tablets and touch PCs only (phones have their own). */}
              {!abc && (
                <KeyGrid
                  keys={PIN_KEYS}
                  captureKeyboard={false}
                  className="hidden md:grid"
                  clearLabel={t('clear')}
                  backspaceLabel={t('classic.backspace')}
                  onKey={(key) => {
                    if (key === 'clear') typePhone('');
                    else if (key === 'back') typePhone(phone.slice(0, -1));
                    else typePhone(phone + key);
                  }}
                />
              )}
            </>
          )}
        </div>

        <div className="space-y-3">
          {!customer && (
            // Beside the keypad, so the keypad fits short tills (A-354).
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void confirm();
              }}
            >
              <div className="space-y-1.5">
                <label htmlFor={nameId} className="text-sm font-medium">
                  {t('classic.phoneOrderName')}
                </label>
                <Input
                  id={nameId}
                  value={name}
                  maxLength={40}
                  autoComplete="off"
                  inputMode={pads ? 'none' : undefined}
                  onFocus={() => setTyping('name')}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('classic.phoneOrderNamePlaceholder')}
                  className="h-12 text-lg"
                />
              </div>
              <button type="submit" className="sr-only" tabIndex={-1}>
                {t('classic.phoneOrderConfirm')}
              </button>
            </form>
          )}
          {!customer && (
            <div aria-live="polite" className="space-y-2 empty:hidden">
              {e164 ? (
                lookup.isPending ? (
                  <Skeleton className="h-16" />
                ) : lookup.data ? (
                  <CustomerCard customer={lookup.data} onChoose={choose} highlight />
                ) : (
                  <div className="space-y-1 rounded-xl border bg-muted/30 p-3">
                    <p className="text-sm text-muted-foreground">
                      {t('customer.notFound', { phone: plainPhone(e164) })}
                    </p>
                    <label className="flex min-h-11 items-center gap-2.5 font-medium">
                      <input
                        type="checkbox"
                        className="size-5 accent-primary"
                        checked={saveNew && !!trimmedName}
                        disabled={!trimmedName}
                        onChange={(e) => setSaveNew(e.target.checked)}
                      />
                      {t('classic.phoneOrderSaveCustomer')}
                    </label>
                    {!trimmedName && (
                      <p className="text-sm text-muted-foreground">
                        {t('classic.phoneOrderNameToSave')}
                      </p>
                    )}
                  </div>
                )
              ) : !phone && trimmedName.length >= 2 ? (
                <NameResults query={trimmedName} onChoose={choose} />
              ) : null}
            </div>
          )}

          {/* The order, to read back to the caller before it goes to the kitchen. */}
          <section
            aria-label={t('classic.phoneOrderSummary')}
            className="rounded-xl border bg-card"
          >
            <h3 className="border-b px-3 py-2 text-xs font-bold tracking-wide text-muted-foreground uppercase">
              {t('classic.phoneOrderSummary')}
            </h3>
            <ul
              className={cn(
                'max-h-56 divide-y divide-border/60 overflow-y-auto px-3 text-base',
                abc && 'hidden',
              )}
            >
              {summary.lines.map((l) => (
                <li key={l.key} className="flex items-center gap-3 py-2">
                  <span className="min-w-7 rounded-md bg-muted px-1.5 text-center font-bold tabular">
                    {l.quantity}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{l.name}</span>
                  <span className="shrink-0 font-medium tabular">{l.amount}</span>
                </li>
              ))}
            </ul>
            <div className="flex items-baseline justify-between gap-2 border-t px-3 py-2">
              <span className="font-bold">{t('total')}</span>
              <span className="text-2xl font-black text-classic-total tabular">
                {summary.total}
              </span>
            </div>
            {summary.kitchenUnits > 0 && (
              <p className="flex items-center gap-1.5 border-t px-3 py-2 text-sm text-muted-foreground">
                <ChefHatIcon aria-hidden className="size-4" />
                {t('classic.phoneOrderKitchen', { count: summary.kitchenUnits })}
              </p>
            )}
          </section>
        </div>
      </div>
      {abc && (
        <TouchKeyboard
          className="mt-3"
          ariaLabel={t('classic.keyboard')}
          autoShift={!name || name.endsWith(' ')}
          onInput={(text) => setName((n) => (n + text).slice(0, 40))}
          onBackspace={() => setName((n) => n.slice(0, -1))}
          onDone={() => setTyping('phone')}
          labels={{
            space: t('classic.kbSpace'),
            backspace: t('classic.backspace'),
            done: t('classic.kbDone'),
            shift: t('classic.kbShift'),
          }}
        />
      )}
    </ResponsiveDialog>
  );
}
