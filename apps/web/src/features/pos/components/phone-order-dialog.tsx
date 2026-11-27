import type { Customer } from '@rbp/types';
import { Button, Input, ResponsiveDialog, Skeleton } from '@rbp/ui';
import { formatPhone, normalizePhone } from '@rbp/utils';
import { UserPlusIcon, UserRoundCheckIcon, XIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCustomerByPhone } from '@/features/customers/api/queries';
import type { DraftCustomer } from '../store/cart-store';
import { customerLabel, heldLabel, toDraft } from '../lib/draft-customer';
import { CustomerCard, NameResults, QuickCreate } from './customer-selector-dialog';

/** Digits, spaces, + and - only, with at least one digit: read as a phone number. */
const looksLikePhone = (v: string) => /^[\d\s+-]+$/.test(v) && /\d/.test(v);

/**
 * Phone order (A-330): who it's for, then Confirm Order. Typing a phone number looks the customer
 * up (found → tap to attach; not found → optionally save them as a new customer); typing a name
 * searches customers like the Customer picker (POS-003). Without a pick, what's typed is the
 * label, and it may be left empty.
 */
export function PhoneOrderDialog({
  open,
  onOpenChange,
  initialCustomer,
  onConfirm,
  busy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The sale's customer, if one was picked already. */
  initialCustomer: DraftCustomer | null;
  onConfirm: (order: { label: string; customer: DraftCustomer | null }) => void;
  busy: boolean;
}) {
  const { t } = useTranslation('pos');
  const id = useId();
  const [text, setText] = useState('');
  const [customer, setCustomer] = useState<DraftCustomer | null>(initialCustomer);
  const [creating, setCreating] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setText('');
      setCustomer(initialCustomer);
      setCreating(false);
    }
  }

  const choose = (c: Customer) => {
    setCustomer(toDraft(c));
    setText('');
    setCreating(false);
  };
  const term = text.trim();
  const confirm = () =>
    onConfirm(
      customer ? { label: heldLabel(customer), customer } : { label: term, customer: null },
    );

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('classic.phoneOrderTitle')}
      closeLabel={t('closeSale')}
      size="md"
      footer={
        <Button size="pos" className="w-full sm:w-auto" loading={busy} onClick={confirm}>
          {t('classic.phoneOrderConfirm')}
        </Button>
      }
    >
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
            <form
              className="space-y-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                confirm();
              }}
            >
              <label htmlFor={id} className="text-sm font-medium">
                {t('classic.phoneOrderWho')}
              </label>
              <Input
                id={id}
                value={text}
                maxLength={40}
                autoFocus
                autoComplete="off"
                onChange={(e) => {
                  setText(e.target.value);
                  setCreating(false);
                }}
                placeholder={t('classic.phoneOrderPlaceholder')}
                className="h-touch-pos text-lg"
              />
            </form>
            <div
              aria-live="polite"
              // The new-customer form gets the dialog's full height (it scrolls), so its Create
              // button isn't hidden in a small box; search results stay compact.
              className={creating ? 'space-y-2' : 'max-h-72 space-y-2 overflow-y-auto'}
            >
              {looksLikePhone(term) ? (
                <PhoneMatch
                  phone={term}
                  creating={creating}
                  onCreate={() => setCreating(true)}
                  onChoose={choose}
                />
              ) : term.length >= 2 ? (
                <NameResults query={term} onChoose={choose} />
              ) : null}
            </div>
          </>
        )}
      </div>
    </ResponsiveDialog>
  );
}

/**
 * A complete phone number: the customer with it, or (on request) a quick form to save them.
 * Nothing while it's still being typed, so the box doesn't flash "invalid number".
 */
function PhoneMatch({
  phone,
  creating,
  onCreate,
  onChoose,
}: {
  phone: string;
  creating: boolean;
  onCreate: () => void;
  onChoose: (c: Customer) => void;
}) {
  const { t } = useTranslation('pos');
  const e164 = normalizePhone(phone);
  const lookup = useCustomerByPhone(e164 ? phone : '');
  if (!e164) return null;
  if (lookup.isPending) return <Skeleton className="h-16" />;
  if (lookup.data) return <CustomerCard customer={lookup.data} onChoose={onChoose} highlight />;
  if (creating) return <QuickCreate phone={e164} onCreated={onChoose} />;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/30 p-3">
      <p className="text-sm text-muted-foreground">
        {t('customer.notFound', { phone: formatPhone(e164) })}
      </p>
      <Button variant="outline" onClick={onCreate}>
        <UserPlusIcon /> {t('classic.phoneOrderSaveCustomer')}
      </Button>
    </div>
  );
}
