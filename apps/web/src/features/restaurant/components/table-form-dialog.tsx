import { zodResolver } from '@hookform/resolvers/zod';
import type { RestaurantTable } from '@rbp/types';
import {
  Button,
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
  NumberInput,
  ResponsiveDialog,
  toast,
} from '@rbp/ui';
import { type TableInput, tableSchema } from '@rbp/validation';
import { useEffect, useId } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/components/use-error-message';
import { applyServerErrors } from '@/lib/form-errors';
import { useCreateTable, useUpdateTable } from '../api/queries';

export type TableFormTarget = { mode: 'create' } | { mode: 'edit'; table: RestaurantTable };

/**
 * REST-001 set-up (A-399): add a table or change one's name, area or seats. Tables are never
 * deleted (the server has no delete); a table's open bills follow a rename. Names are unique at
 * the location: checked here too, since the server answers a duplicate with a 500.
 */
export function TableFormDialog({
  target,
  tables,
  onOpenChange,
}: {
  target: TableFormTarget | null;
  /** Every table at the location, for the area suggestions and the name check. */
  tables: RestaurantTable[];
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('pos');
  const errorMessage = useErrorMessage();
  const create = useCreateTable();
  const update = useUpdateTable();
  const busy = create.isPending || update.isPending;
  const editing = target?.mode === 'edit' ? target.table : null;
  const areas = [...new Set(tables.map((tb) => tb.area))];
  const listId = useId();

  const defaults = (): TableInput =>
    editing
      ? { name: editing.name, area: editing.area, seats: editing.seats }
      : { name: '', area: areas[0] ?? '', seats: 4 };
  const form = useForm<TableInput>({
    resolver: zodResolver(tableSchema),
    defaultValues: defaults(),
  });
  useEffect(() => {
    if (target) form.reset(defaults());
    // Reset only when a different table (or Add) is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const onSubmit = form.handleSubmit((values) => {
    const taken = tables.some(
      (tb) => tb.id !== editing?.id && tb.name.toLowerCase() === values.name.toLowerCase(),
    );
    if (taken) {
      form.setError('name', { message: 'validation.nameTaken' }, { shouldFocus: true });
      return;
    }
    const done = {
      onSuccess: (saved: RestaurantTable) => {
        toast.success(
          t(editing ? 'tables.setup.updated' : 'tables.setup.added', { name: saved.name }),
        );
        onOpenChange(false);
      },
      onError: (e: unknown) => {
        if (!applyServerErrors(form, e)) toast.error(errorMessage(e));
      },
    };
    if (editing) update.mutate({ id: editing.id, body: values }, done);
    else create.mutate(values, done);
  });

  return (
    <ResponsiveDialog
      open={!!target}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      title={
        editing ? t('tables.setup.editTitle', { name: editing.name }) : t('tables.setup.addTitle')
      }
      description={t('tables.setup.hint')}
      closeLabel={t('common:actions.close')}
      size="sm"
      footer={
        <Button
          type="submit"
          form="table-form"
          size="pos"
          className="w-full sm:w-auto"
          loading={busy}
        >
          {editing ? t('tables.setup.save') : t('tables.setup.add')}
        </Button>
      }
    >
      <Form {...form}>
        <form id="table-form" onSubmit={onSubmit} noValidate className="space-y-4">
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>{t('tables.setup.name')}</FormLabel>
                <FormControl>
                  <Input {...field} maxLength={40} autoFocus autoComplete="off" />
                </FormControl>
                {editing && editing.orders.length > 0 && (
                  <FormDescription>{t('tables.setup.renameOpen')}</FormDescription>
                )}
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="area"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>{t('tables.setup.area')}</FormLabel>
                <FormControl>
                  <Input {...field} maxLength={40} list={listId} autoComplete="off" />
                </FormControl>
                <datalist id={listId}>
                  {areas.map((a) => (
                    <option key={a} value={a} />
                  ))}
                </datalist>
                <FormDescription>{t('tables.setup.areaHint')}</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="seats"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>{t('tables.setup.seats')}</FormLabel>
                <FormControl>
                  <NumberInput
                    value={field.value}
                    onChange={(v) => field.onChange(v ?? 0)}
                    onBlur={field.onBlur}
                    name={field.name}
                    ref={field.ref}
                    min={1}
                    max={99}
                    className="w-32"
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </form>
      </Form>
    </ResponsiveDialog>
  );
}
