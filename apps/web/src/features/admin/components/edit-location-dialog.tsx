import type { AdminTenantDetail } from '@rbp/types';
import { Button, Input, ResponsiveDialog, Switch, Textarea, toast } from '@rbp/ui';
import { adminLocationPatchSchema, toFieldErrors } from '@rbp/validation';
import { useState } from 'react';
import { PercentInput } from '@/features/settings/components/percent-input';
import { useUpdateLocation } from '../api/queries';
import { adminErrorText, serverFieldErrors } from '../lib/error-text';
import { Field } from './field';

type Location = AdminTenantDetail['locations'][number];

/**
 * ADM-004 fix a location remotely: name, receipt address, open/closed and the till's charges.
 * Charges start blank: only what is typed is changed (the console doesn't read POS settings).
 */
export function EditLocationDialog({
  tenantId,
  location,
  onClose,
}: {
  tenantId: string;
  location: Location | null;
  onClose: () => void;
}) {
  const save = useUpdateLocation(tenantId);
  const [form, setForm] = useState({
    name: '',
    address: '',
    isActive: true,
    serviceChargeBps: null as number | null,
    taxRateBps: null as number | null,
    taxLabel: '',
    receiptFooter: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<string | null>(null);
  if ((location?.id ?? null) !== shown) {
    setShown(location?.id ?? null);
    if (location) {
      setForm({
        name: location.name,
        address: location.address,
        isActive: location.isActive,
        serviceChargeBps: null,
        taxRateBps: null,
        taxLabel: '',
        receiptFooter: '',
      });
      setErrors({});
    }
  }

  const submit = () => {
    if (!location) return;
    const patch = {
      name: form.name,
      address: form.address,
      isActive: form.isActive,
      ...(form.serviceChargeBps !== null ? { serviceChargeBps: form.serviceChargeBps } : {}),
      ...(form.taxRateBps !== null ? { taxRateBps: form.taxRateBps } : {}),
      ...(form.taxLabel.trim() ? { taxLabel: form.taxLabel } : {}),
      ...(form.receiptFooter.trim() ? { receiptFooter: form.receiptFooter } : {}),
    };
    const parsed = adminLocationPatchSchema.safeParse(patch);
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    save.mutate(
      { locationId: location.id, patch: parsed.data },
      {
        onSuccess: () => {
          toast.success(`${form.name} saved`);
          onClose();
        },
        onError: (e) => {
          setErrors(serverFieldErrors(e));
          toast.error(adminErrorText(e));
        },
      },
    );
  };

  return (
    <ResponsiveDialog
      open={!!location}
      onOpenChange={(o) => !o && !save.isPending && onClose()}
      title={`Edit ${location?.name ?? 'location'}`}
      description="Leave a charge empty to keep what the location has now."
      closeLabel="Close"
      size="lg"
      footer={
        <Button loading={save.isPending} onClick={submit}>
          Save
        </Button>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Location name" error={errors.name} wide>
          {(id) => (
            <Input
              id={id}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          )}
        </Field>
        <Field label="Address" hint="One receipt line per line" error={errors.address} wide>
          {(id) => (
            <Textarea
              id={id}
              rows={2}
              maxLength={160}
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
            />
          )}
        </Field>
        <Field label="Service charge" hint="Empty = unchanged" error={errors.serviceChargeBps}>
          {(id) => (
            <PercentInput
              id={id}
              value={form.serviceChargeBps}
              onChange={(v) => setForm({ ...form, serviceChargeBps: v })}
            />
          )}
        </Field>
        <Field label="Tax rate" hint="Empty = unchanged" error={errors.taxRateBps}>
          {(id) => (
            <PercentInput
              id={id}
              value={form.taxRateBps}
              onChange={(v) => setForm({ ...form, taxRateBps: v })}
            />
          )}
        </Field>
        <Field label="Tax label" hint="Empty = unchanged" error={errors.taxLabel}>
          {(id) => (
            <Input
              id={id}
              maxLength={12}
              value={form.taxLabel}
              onChange={(e) => setForm({ ...form, taxLabel: e.target.value })}
            />
          )}
        </Field>
        <Field label="Receipt footer" hint="Empty = unchanged" error={errors.receiptFooter}>
          {(id) => (
            <Input
              id={id}
              maxLength={120}
              value={form.receiptFooter}
              onChange={(e) => setForm({ ...form, receiptFooter: e.target.value })}
            />
          )}
        </Field>
        <label className="flex items-center gap-3 text-sm sm:col-span-2">
          <Switch
            checked={form.isActive}
            onCheckedChange={(v) => setForm({ ...form, isActive: v })}
          />
          Open (staff can sell here)
        </label>
      </div>
    </ResponsiveDialog>
  );
}
