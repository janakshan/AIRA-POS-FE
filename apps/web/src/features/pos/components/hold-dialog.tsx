import { Button, ResponsiveDialog } from '@rbp/ui';
import { TouchInput } from '@/components/touch-typing';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** POS-010: optional label, then park the sale as a HELD order. */
export function HoldDialog({
  open,
  onOpenChange,
  defaultLabel,
  onHold,
  busy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultLabel: string;
  onHold: (label: string) => void;
  busy: boolean;
}) {
  const { t } = useTranslation('pos');
  const id = useId();
  const [label, setLabel] = useState(defaultLabel);
  // Starts closed, so a dialog mounted already open (WhenOpen) is set up as on any opening.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setLabel(defaultLabel);
  }
  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('hold.title')}
      closeLabel={t('closeSale')}
      size="sm"
      footer={
        <Button
          size="pos"
          className="w-full sm:w-auto"
          loading={busy}
          onClick={() => onHold(label.trim())}
        >
          {t('hold.confirm')}
        </Button>
      }
    >
      <form
        data-screen-id="POS-010"
        className="space-y-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          onHold(label.trim());
        }}
      >
        <label htmlFor={id} className="text-sm font-medium">
          {t('hold.label')}
        </label>
        <TouchInput
          id={id}
          value={label}
          maxLength={40}
          autoFocus
          capitalize
          onValueChange={setLabel}
          // Done on the touch keyboard holds it, like Enter.
          onDone={() => onHold(label.trim())}
          placeholder={t('hold.labelPlaceholder')}
        />
      </form>
    </ResponsiveDialog>
  );
}
