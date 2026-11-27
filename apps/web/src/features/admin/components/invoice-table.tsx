import type { AdminInvoice, AdminPaymentInput } from '@rbp/types';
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
  StatusBadge,
  type StatusTone,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  toast,
} from '@rbp/ui';
import { adminVoidInvoiceSchema, toFieldErrors } from '@rbp/validation';
import { useState } from 'react';
import { Link } from 'react-router';
import { useAdminCan, usePayInvoice, useVoidInvoice } from '../api/queries';
import { adminErrorText } from '../lib/error-text';
import { formatDate, money } from '../lib/format';
import { Field } from './field';

const STATUS: Record<AdminInvoice['status'], { label: string; tone: StatusTone }> = {
  DUE: { label: 'Due', tone: 'info' },
  OVERDUE: { label: 'Overdue', tone: 'danger' },
  PAID: { label: 'Paid', tone: 'success' },
  VOID: { label: 'Void', tone: 'neutral' },
};

const METHODS: { value: AdminPaymentInput['method']; label: string }[] = [
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'CASH', label: 'Cash' },
  { value: 'CARD', label: 'Card' },
  { value: 'CHEQUE', label: 'Cheque' },
];

/** ADM-008 invoices with record-payment and void. `suspended` = tenant ids currently suspended. */
export function InvoiceTable({
  invoices,
  showTenant = true,
  suspended = [],
}: {
  invoices: AdminInvoice[];
  showTenant?: boolean;
  suspended?: string[];
}) {
  const can = useAdminCan('billing.manage');
  const pay = usePayInvoice();
  const voidInvoice = useVoidInvoice();
  const [paying, setPaying] = useState<AdminInvoice | null>(null);
  const [method, setMethod] = useState<AdminPaymentInput['method']>('BANK_TRANSFER');
  const [reference, setReference] = useState('');
  const [reactivate, setReactivate] = useState(true);
  const [voiding, setVoiding] = useState<AdminInvoice | null>(null);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (invoices.length === 0) return <p className="text-sm text-muted-foreground">No invoices.</p>;

  return (
    <>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Invoice</TableHead>
              {showTenant && <TableHead>Business</TableHead>}
              <TableHead>Plan</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>Due</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {invoices.map((inv) => {
              const open = inv.status === 'DUE' || inv.status === 'OVERDUE';
              return (
                <TableRow key={inv.id}>
                  <TableCell>
                    <span className="block font-mono text-sm">{inv.number}</span>
                    <span className="text-xs text-muted-foreground">
                      {formatDate(inv.periodStart)} – {formatDate(inv.periodEnd)}
                    </span>
                  </TableCell>
                  {showTenant && (
                    <TableCell>
                      <Link
                        to={`/admin/tenants/${inv.tenantId}?tab=billing`}
                        className="font-medium hover:underline"
                      >
                        {inv.tenantName}
                      </Link>
                    </TableCell>
                  )}
                  <TableCell className="text-sm">{inv.planName}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {money(inv.amount, inv.currency)}
                  </TableCell>
                  <TableCell className="text-sm whitespace-nowrap">
                    {formatDate(inv.dueAt)}
                  </TableCell>
                  <TableCell>
                    <StatusBadge size="sm" tone={STATUS[inv.status].tone}>
                      {STATUS[inv.status].label}
                    </StatusBadge>
                    {inv.status === 'PAID' && (
                      <span className="block pt-1 text-xs text-muted-foreground">
                        {formatDate(inv.paidAt)}
                        {inv.reference && ` · ${inv.reference}`}
                      </span>
                    )}
                    {inv.status === 'VOID' && inv.voidReason && (
                      <span className="block max-w-40 truncate pt-1 text-xs text-muted-foreground">
                        {inv.voidReason}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    {open && can && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setMethod('BANK_TRANSFER');
                            setReference('');
                            setReactivate(true);
                            setPaying(inv);
                          }}
                        >
                          Record payment
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setReason('');
                            setErrors({});
                            setVoiding(inv);
                          }}
                        >
                          Void
                        </Button>
                      </>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <ResponsiveDialog
        open={!!paying}
        onOpenChange={(o) => !o && !pay.isPending && setPaying(null)}
        title={`Record payment for ${paying?.number ?? ''}`}
        description={
          paying ? `${paying.tenantName} · ${money(paying.amount, paying.currency)}` : ''
        }
        closeLabel="Close"
        footer={
          <Button
            loading={pay.isPending}
            onClick={() =>
              paying &&
              pay.mutate(
                {
                  invoiceId: paying.id,
                  input: {
                    method,
                    ...(reference.trim() ? { reference: reference.trim() } : {}),
                    ...(suspended.includes(paying.tenantId) ? { reactivate } : {}),
                  },
                },
                {
                  onSuccess: () => {
                    toast.success(`${paying.number} marked paid`);
                    setPaying(null);
                  },
                  onError: (e) => toast.error(adminErrorText(e)),
                },
              )
            }
          >
            Mark paid
          </Button>
        }
      >
        <div className="grid gap-4">
          <Field label="Method">
            {(id) => (
              <Select
                value={method}
                onValueChange={(v) => setMethod(v as AdminPaymentInput['method'])}
              >
                <SelectTrigger id={id} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {METHODS.map((m) => (
                    <SelectItem key={m.value} value={m.value}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          <Field label="Reference" hint="Bank slip, cheque or receipt number">
            {(id) => (
              <Input
                id={id}
                maxLength={80}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            )}
          </Field>
          {paying && suspended.includes(paying.tenantId) && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={reactivate} onCheckedChange={(on) => setReactivate(on === true)} />
              Reactivate the business (it is suspended)
            </label>
          )}
        </div>
      </ResponsiveDialog>

      <ResponsiveDialog
        open={!!voiding}
        onOpenChange={(o) => !o && !voidInvoice.isPending && setVoiding(null)}
        title={`Void ${voiding?.number ?? ''}?`}
        description="The invoice is kept but no longer owed. Use it for an invoice issued by mistake."
        closeLabel="Close"
        footer={
          <Button
            variant="destructive"
            loading={voidInvoice.isPending}
            onClick={() => {
              if (!voiding) return;
              const parsed = adminVoidInvoiceSchema.safeParse({ reason });
              if (!parsed.success) {
                setErrors(toFieldErrors(parsed.error));
                return;
              }
              voidInvoice.mutate(
                { invoiceId: voiding.id, reason: parsed.data.reason },
                {
                  onSuccess: () => {
                    toast.success(`${voiding.number} voided`);
                    setVoiding(null);
                  },
                  onError: (e) => toast.error(adminErrorText(e)),
                },
              );
            }}
          >
            Void invoice
          </Button>
        }
      >
        <Field label="Reason" error={errors.reason}>
          {(id) => (
            <Textarea
              id={id}
              rows={2}
              maxLength={200}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </Field>
      </ResponsiveDialog>
    </>
  );
}
