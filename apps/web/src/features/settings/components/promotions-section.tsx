import { zodResolver } from '@hookform/resolvers/zod';
import type { Promotion } from '@rbp/types';
import {
  Button,
  Card,
  CardContent,
  EmptyState,
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
  MoneyInput,
  ResponsiveDialog,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  toast,
} from '@rbp/ui';
import { formatMoney } from '@rbp/utils';
import { type CreatePromotionInput, createPromotionSchema } from '@rbp/validation';
import { PlusIcon, TagIcon } from 'lucide-react';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { QueryError } from '@/components/query-error';
import { useErrorMessage } from '@/components/use-error-message';
import { useTenantCurrency } from '@/features/catalog/lib/currency';
import { useCreatePromotion, usePromotions } from '@/features/pos/api/queries';
import { applyServerErrors } from '@/lib/form-errors';
import { PercentInput } from './percent-input';

/**
 * SET-007 Promotions (A-400): the named discounts staff pick in the till's Discount box. They are
 * for the whole business, not one location. The server can only add them, so there is no edit or
 * remove here yet.
 */
export function PromotionsSection() {
  const { t } = useTranslation('settings');
  const promotions = usePromotions();
  const [adding, setAdding] = useState(false);

  return (
    <section aria-labelledby="promotions-title" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="promotions-title" className="text-lg font-semibold">
            {t('promotions.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('promotions.hint')}</p>
        </div>
        <Button variant="outline" onClick={() => setAdding(true)}>
          <PlusIcon /> {t('promotions.add')}
        </Button>
      </div>
      <Card>
        <CardContent>
          {promotions.isError ? (
            <QueryError error={promotions.error} onRetry={() => void promotions.refetch()} />
          ) : !promotions.data ? (
            <Skeleton className="h-24" />
          ) : !promotions.data.length ? (
            <EmptyState icon={TagIcon} title={t('promotions.none')} />
          ) : (
            <ul className="divide-y">
              {promotions.data.map((p) => (
                <li key={p.code} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{p.name}</span>
                    <span className="font-mono text-xs text-muted-foreground">{p.code}</span>
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {t(`promotions.scopes.${p.scope}`)}
                  </span>
                  <span className="w-24 text-right font-semibold tabular-nums">
                    {p.mode === 'PERCENT' ? (
                      `${p.value / 100}%`
                    ) : (
                      <PromotionMoney value={p.value} />
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <AddPromotionDialog open={adding} existing={promotions.data ?? []} onOpenChange={setAdding} />
    </section>
  );
}

function PromotionMoney({ value }: { value: number }) {
  const { i18n } = useTranslation();
  const { currency } = useTenantCurrency();
  return <>{formatMoney({ amount: value, currency }, localeFor(i18n.language))}</>;
}

const EMPTY: CreatePromotionInput = {
  code: '',
  name: '',
  mode: 'PERCENT',
  value: 0,
  scope: 'ORDER',
};

function AddPromotionDialog({
  open,
  existing,
  onOpenChange,
}: {
  open: boolean;
  existing: Promotion[];
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('settings');
  const { currency, symbol } = useTenantCurrency();
  const errorMessage = useErrorMessage();
  const create = useCreatePromotion();
  const form = useForm<CreatePromotionInput>({
    resolver: zodResolver(createPromotionSchema),
    defaultValues: EMPTY,
  });
  const mode = useWatch({ control: form.control, name: 'mode' });

  const close = (o: boolean) => {
    if (create.isPending) return;
    if (!o) form.reset(EMPTY);
    onOpenChange(o);
  };

  const onSubmit = form.handleSubmit((values) => {
    if (existing.some((p) => p.code === values.code)) {
      form.setError('code', { message: 'validation.promotionCodeTaken' }, { shouldFocus: true });
      return;
    }
    create.mutate(values, {
      onSuccess: (saved) => {
        toast.success(t('promotions.added', { name: saved.name }));
        close(false);
      },
      onError: (e) => {
        if (!applyServerErrors(form, e)) toast.error(errorMessage(e));
      },
    });
  });

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={close}
      title={t('promotions.addTitle')}
      description={t('promotions.addHint')}
      closeLabel={t('common:actions.close')}
      size="sm"
      footer={
        <Button
          type="submit"
          form="promotion-form"
          size="pos"
          className="w-full sm:w-auto"
          loading={create.isPending}
        >
          {t('promotions.add')}
        </Button>
      }
    >
      <Form {...form}>
        <form id="promotion-form" onSubmit={onSubmit} noValidate className="space-y-4">
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>{t('promotions.name')}</FormLabel>
                <FormControl>
                  <Input {...field} maxLength={40} autoFocus autoComplete="off" />
                </FormControl>
                <FormDescription>{t('promotions.nameHint')}</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="code"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>{t('promotions.code')}</FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    maxLength={20}
                    autoComplete="off"
                    className="font-mono uppercase"
                    onChange={(e) => field.onChange(e.target.value.toUpperCase())}
                  />
                </FormControl>
                <FormDescription>{t('promotions.codeHint')}</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="scope"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('promotions.scope')}</FormLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <FormControl>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="ORDER">{t('promotions.scopes.ORDER')}</SelectItem>
                    <SelectItem value="LINE">{t('promotions.scopes.LINE')}</SelectItem>
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="mode"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('charges.mode')}</FormLabel>
                  <Select
                    value={field.value}
                    onValueChange={(v) => {
                      field.onChange(v);
                      form.setValue('value', 0);
                    }}
                  >
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="PERCENT">{t('charges.modes.PERCENT')}</SelectItem>
                      <SelectItem value="FIXED">{t('charges.modes.FIXED')}</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="value"
              render={({ field }) => (
                <FormItem>
                  <FormLabel required>{t('promotions.value')}</FormLabel>
                  <FormControl>
                    {mode === 'PERCENT' ? (
                      <PercentInput
                        value={field.value > 0 ? field.value : null}
                        onChange={(bps) => field.onChange(bps ?? 0)}
                        onBlur={field.onBlur}
                        name={field.name}
                      />
                    ) : (
                      <MoneyInput
                        currency={currency}
                        symbol={symbol}
                        value={field.value > 0 ? { amount: field.value, currency } : null}
                        onChange={(m) => field.onChange(m?.amount ?? 0)}
                        onBlur={field.onBlur}
                        name={field.name}
                      />
                    )}
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <p className="text-xs text-muted-foreground">{t('promotions.noEdit')}</p>
        </form>
      </Form>
    </ResponsiveDialog>
  );
}
