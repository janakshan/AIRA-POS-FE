import type { CreateTenantResult } from '@rbp/types';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  PageHeader,
} from '@rbp/ui';
import { CopyIcon, PrinterIcon, ShieldAlertIcon } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { Screen } from '@/components/screen';
import { Secret } from '../components/secret';
import { copyText } from '../lib/copy-text';
import { formatDate, money } from '../lib/format';

function summaryText(r: CreateTenantResult): string {
  return [
    `Tenant: ${r.tenant.name} (${r.tenant.code})`,
    r.location && `Location: ${r.location.name} (${r.location.code})`,
    `Owner login: ${r.owner.email}`,
    r.owner.generatedPassword && `Password: ${r.owner.generatedPassword}`,
    r.subscription &&
      `Plan: ${r.subscription.planName}, ${money(r.subscription.priceMonthly, r.subscription.currency)} / month`,
    ...r.devices.map((d) => `Device ${d.name}: ${d.activationCode ?? '—'}`),
  ]
    .filter(Boolean)
    .join('\n');
}

/** ADM-003 what the create returned that is never shown again: password and activation codes. */
export function TenantCreatedPage() {
  const result = (useLocation().state as { result?: CreateTenantResult } | null)?.result;
  const hasSecrets =
    !!result?.owner.generatedPassword || !!result?.devices.some((d) => d.activationCode);

  // Leaving or reloading loses the one-time values: ask first.
  useEffect(() => {
    if (!hasSecrets) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasSecrets]);

  if (!result) {
    return (
      <Screen id="ADM-003" title="Tenant created">
        <EmptyState
          icon={ShieldAlertIcon}
          title="Nothing to show"
          description="One-time credentials are only shown right after a tenant is created."
          action={
            <Button asChild variant="outline">
              <Link to="/admin/tenants">Back to tenants</Link>
            </Button>
          }
        />
      </Screen>
    );
  }

  return (
    <Screen id="ADM-003" title="Tenant created">
      <div className="mx-auto max-w-2xl space-y-4">
        <PageHeader
          title={`${result.tenant.name} is ready`}
          description={`Tenant ${result.tenant.code}${result.tenant.id ? ` · ${result.tenant.id}` : ''}`}
          actions={
            <div className="flex gap-2 print:hidden">
              <Button variant="outline" onClick={() => copyText(summaryText(result), 'Summary')}>
                <CopyIcon aria-hidden />
                Copy all
              </Button>
              <Button variant="outline" onClick={() => window.print()}>
                <PrinterIcon aria-hidden />
                Print
              </Button>
            </div>
          }
        />
        {hasSecrets && (
          <Alert tone="warning" title="Shown once — save these now">
            The password and activation codes below are not stored anywhere you can read them again.
            Hand them to the owner before you leave this page.
          </Alert>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Owner login</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <Secret label="Email" value={result.owner.email} />
            {result.owner.generatedPassword ? (
              <Secret label="Password" value={result.owner.generatedPassword} />
            ) : (
              <p className="text-sm text-muted-foreground">
                {result.owner.existingLogin
                  ? 'This email already had a login: the owner keeps their existing password.'
                  : 'The owner signs in with the password you set.'}
              </p>
            )}
            {result.location && (
              <p className="text-sm text-muted-foreground">
                First location: {result.location.name} ({result.location.code})
              </p>
            )}
          </CardContent>
        </Card>

        {result.subscription && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Plan</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <p>
                <span className="font-medium">{result.subscription.planName}</span> ·{' '}
                {money(result.subscription.priceMonthly, result.subscription.currency)} / month
                {result.subscription.custom && ' · custom features or limits'}
              </p>
              {result.subscription.trialEndsAt && (
                <p>Free trial until {formatDate(result.subscription.trialEndsAt)}.</p>
              )}
              {result.subscription.firstInvoice ? (
                <p>
                  First invoice {result.subscription.firstInvoice.number}:{' '}
                  {money(result.subscription.firstInvoice.amount, result.subscription.currency)},
                  due {formatDate(result.subscription.firstInvoice.dueAt)}.
                </p>
              ) : (
                <p>First invoice on {formatDate(result.subscription.nextInvoiceAt)}.</p>
              )}
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Device activation codes</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {result.devices.length === 0 ? (
              <p className="text-sm text-muted-foreground">No devices were created.</p>
            ) : (
              result.devices.map((d, i) => (
                <Secret
                  key={d.id ?? i}
                  label={`${d.name} (${d.type.replace(/_/g, ' ').toLowerCase()})`}
                  value={d.activationCode ?? '—'}
                />
              ))
            )}
          </CardContent>
        </Card>

        <div className="flex justify-end gap-2 print:hidden">
          <Button asChild variant="outline">
            <Link to="/admin/tenants/new">Create another</Link>
          </Button>
          <Button asChild>
            <Link to="/admin/tenants">Done</Link>
          </Button>
        </div>
      </div>
    </Screen>
  );
}
