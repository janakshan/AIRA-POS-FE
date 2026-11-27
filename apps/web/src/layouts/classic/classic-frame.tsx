import { ConfirmDialog } from '@rbp/ui';
import { cn } from '@rbp/utils';
import { LogOutIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useLogout, useMe } from '@/features/auth/api/queries';
import { OfflineNotice, SkipLink } from '../components/a11y';
import { HeaderClock } from '../components/header-clock';
import { LocationSwitcher } from '../components/location-switcher';
import { RefreshButton } from '../components/refresh-button';
import { UserMenu } from '../components/user-menu';

/**
 * Classic screen frame (old Venmean shell, frmRolex): black header with the logo, a big mode
 * title and Log out; the work area; and the fixed grey action column on the right.
 */
export function ClassicFrame({
  title,
  column,
  children,
  mainClassName,
}: {
  /** Big white mode title under the logo: "Sales", "Current Sales", "Tools"… */
  title: ReactNode;
  /** Right-hand action buttons, top to bottom. None: the work area takes the full width. */
  column?: ReactNode;
  children: ReactNode;
  mainClassName?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: me } = useMe();
  const logout = useLogout();
  // Sign out sits beside the sale: ask first, so a stray tap doesn't lock the till mid-sale.
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const primary = me?.tenant.branding.primaryColor;
  // The signed-in user runs the till. A PIN entered for one approval (a manager okaying a void)
  // doesn't make that person the cashier, so lastVerification is not used here.
  const cashier = me?.user.displayName;

  return (
    <div data-classic className="flex h-dvh flex-col overflow-hidden bg-classic-work">
      <SkipLink />
      <OfflineNotice />
      {/* Logo and the clock/cashier/sign-out cluster keep their size; the title takes the space
          between them and truncates, so a long title ("Table Sales · T3 · Order …") never runs
          into the clock. */}
      <header className="flex min-h-16 shrink-0 items-center gap-2 bg-classic-header px-2 py-1.5 text-classic-header-foreground sm:gap-4 sm:px-4">
        <Link
          to="/"
          className="flex min-w-0 shrink items-center gap-3 rounded-md focus-ring lg:max-w-72"
          aria-label={me?.tenant.name ?? t('appName')}
        >
          <span
            className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary text-lg font-black text-primary-foreground sm:size-12 sm:text-xl"
            style={primary ? { backgroundColor: primary } : undefined}
          >
            {me?.tenant.branding.logoText ?? 'R'}
          </span>
          <span className="hidden min-w-0 lg:block">
            <span className="block truncate text-lg leading-tight font-bold">
              {me?.tenant.name}
            </span>
            <span className="block truncate text-xs opacity-75">
              {me?.currentLocation?.name}
              {me?.device && ` · ${me.device.name}`}
            </span>
          </span>
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-center text-lg font-black tracking-tight sm:text-2xl xl:text-3xl">
          {title}
        </h1>
        <div className="flex shrink-0 items-center gap-3">
          {/* Clock and cashier read the same way: bold value, small caption, a divider between. */}
          {/* Phones show their own clock in the status bar. */}
          <HeaderClock className="items-start max-sm:hidden" />
          {/* Who is selling: the PIN-verified operator on a shared till, else the signed-in user. */}
          {cashier && (
            <span className="hidden min-w-0 flex-col border-l border-white/20 pl-3 leading-tight xl:flex">
              <span className="max-w-40 truncate text-lg font-bold">{cashier}</span>
              {/* Their role (Owner, Manager, …), not a fixed "Cashier" caption. */}
              <span className="max-w-40 truncate text-xs opacity-75">
                {me?.roles.map((r) => r.name).join(', ') || t('shell.cashier')}
              </span>
            </span>
          )}
          {/* Same picker as the modern top bar; only for people with more than one location. */}
          {(me?.locations.length ?? 0) > 1 && (
            <LocationSwitcher
              variant="dark"
              className="hidden border-l border-white/20 pl-3 md:flex"
            />
          )}
          <div className="flex items-center gap-2 border-white/20 sm:border-l sm:pl-3">
            <RefreshButton variant="dark" />
            <div className="rounded-full bg-white/10">
              <UserMenu />
            </div>
            <button
              type="button"
              className="flex h-11 items-center gap-2 rounded-md border border-white/30 px-3 text-base font-bold focus-ring hover:bg-white/10 active:brightness-90"
              onClick={() => setConfirmSignOut(true)}
            >
              <LogOutIcon className="size-5" aria-hidden />
              <span className="hidden whitespace-nowrap lg:inline">{t('actions.signOut')}</span>
            </button>
          </div>
        </div>
      </header>
      {/* Wide: action column on the right. Tablet / phone: a scrolling row of actions below. */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <main
          id="main"
          tabIndex={-1}
          className={cn('min-h-0 min-w-0 flex-1 outline-none', mainClassName)}
        >
          {children}
        </main>
        {column && (
          <nav
            aria-label={t('uiMode.actions')}
            className="flex shrink-0 gap-2 overflow-x-auto bg-classic-column p-2 lg:w-32 lg:flex-col lg:overflow-y-auto xl:w-44 max-lg:[&>*]:min-h-14 max-lg:[&>*]:min-w-28 max-lg:[&>*]:text-base lg:[@media(max-height:800px)]:gap-1.5 lg:[@media(max-height:800px)]:p-1.5"
          >
            {column}
          </nav>
        )}
      </div>
      <ConfirmDialog
        open={confirmSignOut}
        onOpenChange={setConfirmSignOut}
        title={t('signOutConfirm.title')}
        description={t('signOutConfirm.description')}
        confirmLabel={t('actions.signOut')}
        cancelLabel={t('actions.cancel')}
        onConfirm={() =>
          logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) })
        }
      />
    </div>
  );
}
