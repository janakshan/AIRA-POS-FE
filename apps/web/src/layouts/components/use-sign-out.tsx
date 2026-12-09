import { ConfirmDialog } from '@rbp/ui';
import { formatElapsed, formatMoney } from '@rbp/utils';
import { TriangleAlertIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { localeFor } from '@/app/i18n';
import { useLogout } from '@/features/auth/api/queries';
import { useUnpaidSales } from '@/features/pos/hooks/use-unpaid-sales';
import { useOfflineStore } from '@/features/offline/offline-store';
import { useUiMode } from '@/features/ui-mode/use-ui-mode';

const LISTED = 5;

/**
 * Sign out, with a last look at unpaid sales (A-377): when sales at this location aren't paid,
 * signing out first lists them, with Go to Current Sales (to take the payment) or Sign out anyway.
 * `confirm` also asks when everything is paid (the till's own Sign out button, so a stray tap
 * doesn't lock it mid-sale).
 */
export function useSignOut({ confirm = false }: { confirm?: boolean } = {}): {
  request: () => void;
  dialog: ReactNode;
} {
  const { t, i18n } = useTranslation();
  const locale = localeFor(i18n.language);
  const navigate = useNavigate();
  const logout = useLogout();
  const { classic } = useUiMode();
  const unpaid = useUnpaidSales();
  const [open, setOpen] = useState(false);
  const count = unpaid.orders.length;
  // Offline selling: things made offline that haven't reached the server yet.
  const waiting = useOfflineStore((s) => (s.enabled ? s.sync.pending + s.sync.rejected : 0));

  const signOut = () =>
    logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) });
  const request = () => (confirm || count > 0 || waiting > 0 ? setOpen(true) : signOut());

  const dialog = (
    <ConfirmDialog
      open={open}
      onOpenChange={setOpen}
      title={t('signOutConfirm.title')}
      description={
        count > 0 ? (
          <>
            {/* Both warnings: tables are almost always unpaid in a restaurant (OFFLINE-17). */}
            {waiting > 0 && (
              <span className="mb-3 block font-semibold text-foreground">
                {t('offline.signOutWaiting', { count: waiting })}
              </span>
            )}
            <span
              role="status"
              className="mb-3 flex w-full items-center gap-3 rounded-xl bg-status-warning/25 px-4 py-3 text-lg font-bold text-destructive"
            >
              <TriangleAlertIcon aria-hidden className="size-7 shrink-0" />
              {t('signOutConfirm.unpaid', {
                count,
                total: formatMoney(unpaid.total, locale),
              })}
            </span>
            <span className="block space-y-1">
              {unpaid.orders.slice(0, LISTED).map((o) => (
                <span key={o.id} className="flex justify-between gap-3 text-foreground tabular">
                  <span className="truncate">
                    {[o.number, o.table?.name ?? o.holdLabel].filter(Boolean).join(' · ')}
                    <span className="text-muted-foreground"> · {formatElapsed(o.createdAt)}</span>
                  </span>
                  <span className="shrink-0 font-semibold">
                    {formatMoney(o.totals.total, locale)}
                  </span>
                </span>
              ))}
              {count > LISTED && (
                <span className="block text-muted-foreground">
                  {t('signOutConfirm.more', { count: count - LISTED })}
                </span>
              )}
            </span>
            <span className="mt-3 block">{t('signOutConfirm.unpaidHint')}</span>
          </>
        ) : waiting > 0 ? (
          t('offline.signOutWaiting', { count: waiting })
        ) : (
          t('signOutConfirm.description')
        )
      }
      confirmLabel={count > 0 ? t('signOutConfirm.anyway') : t('actions.signOut')}
      destructive={count > 0}
      wide={count > 0}
      cancelLabel={t('actions.cancel')}
      {...(count > 0
        ? {
            extraAction: {
              label: t('signOutConfirm.toSales'),
              onClick: () => {
                setOpen(false);
                navigate(classic ? '/pos/current' : '/pos');
              },
            },
          }
        : {})}
      onConfirm={signOut}
    />
  );
  return { request, dialog };
}
