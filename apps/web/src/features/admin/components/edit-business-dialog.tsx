import type { AdminTenantDetail, LanguageCode } from '@rbp/types';
import {
  Button,
  Checkbox,
  Input,
  ResponsiveDialog,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from '@rbp/ui';
import { adminBusinessPatchSchema, toFieldErrors } from '@rbp/validation';
import { useState } from 'react';
import { useUpdateBusiness } from '../api/queries';
import { LANGUAGE_LABELS } from '../lib/draft';
import { adminErrorText, serverFieldErrors } from '../lib/error-text';
import { Field } from './field';

const LANGS: LanguageCode[] = ['en', 'ta', 'si'];

/** ADM-004 business details, changed for the owner (name, receipt header, languages). */
export function EditBusinessDialog({
  tenant: t,
  open,
  onOpenChange,
}: {
  tenant: AdminTenantDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const save = useUpdateBusiness(t.id);
  const initial = () => ({
    name: t.name,
    logoText: t.logoText ?? '',
    tagline: t.tagline ?? '',
    phone: t.phone ?? '',
    taxRegNo: t.taxRegNo ?? '',
    timezone: t.timezone ?? 'Asia/Colombo',
    languages: (t.languages ?? ['en']) as LanguageCode[],
    defaultLanguage: (t.defaultLanguage ?? 'en') as LanguageCode,
    allowOldUploads: t.allowOldUploads ?? false,
  });
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setForm(initial());
      setErrors({});
    }
  }

  const submit = () => {
    const parsed = adminBusinessPatchSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    if (!form.languages.includes(form.defaultLanguage)) {
      setErrors({ defaultLanguage: 'The default language must be one of the languages' });
      return;
    }
    save.mutate(parsed.data, {
      onSuccess: () => {
        toast.success('Business details saved');
        onOpenChange(false);
      },
      onError: (e) => {
        setErrors(serverFieldErrors(e));
        toast.error(adminErrorText(e));
      },
    });
  };

  const text = (
    key: 'name' | 'logoText' | 'tagline' | 'phone' | 'taxRegNo' | 'timezone',
    label: string,
    max?: number,
    wide = false,
  ) => (
    <Field label={label} error={errors[key]} wide={wide}>
      {(id) => (
        <Input
          id={id}
          value={form[key]}
          {...(max ? { maxLength: max } : {})}
          onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        />
      )}
    </Field>
  );

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(o) => !save.isPending && onOpenChange(o)}
      title="Edit business details"
      description="Changes show on receipts and in the app the next time staff load a page."
      closeLabel="Close"
      size="lg"
      footer={
        <Button loading={save.isPending} onClick={submit}>
          Save
        </Button>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {text('name', 'Business name', 120, true)}
        {text('logoText', 'Logo text', 3)}
        {text('tagline', 'Business type (receipt)', 60)}
        {text('phone', 'Phone')}
        {text('taxRegNo', 'Tax registration no.')}
        {text('timezone', 'Timezone')}
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Languages</p>
          <div className="flex flex-wrap gap-4">
            {LANGS.map((l) => (
              <label key={l} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={form.languages.includes(l)}
                  onCheckedChange={(on) =>
                    setForm({
                      ...form,
                      languages: on
                        ? [...form.languages, l]
                        : form.languages.filter((x) => x !== l),
                    })
                  }
                />
                {LANGUAGE_LABELS[l]}
              </label>
            ))}
          </div>
          {errors.languages && (
            <p className="text-xs text-status-danger-fg" role="alert">
              {errors.languages}
            </p>
          )}
        </div>
        <Field label="Default language" error={errors.defaultLanguage}>
          {(id) => (
            <Select
              value={form.defaultLanguage}
              onValueChange={(v) => setForm({ ...form, defaultLanguage: v as LanguageCode })}
            >
              <SelectTrigger id={id} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LANGS.map((l) => (
                  <SelectItem key={l} value={l}>
                    {LANGUAGE_LABELS[l]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        <label className="flex items-start gap-3 text-sm sm:col-span-2">
          <Checkbox
            checked={form.allowOldUploads}
            onCheckedChange={(on) => setForm({ ...form, allowOldUploads: on === true })}
            className="mt-0.5"
          />
          <span>
            <span className="font-medium">Take offline sales older than 7 days</span>
            <span className="block text-muted-foreground">
              For a till that was offline a long time. Turn it off again once it has uploaded.
            </span>
          </span>
        </label>
      </div>
    </ResponsiveDialog>
  );
}
