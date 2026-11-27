import type { AdminPermission } from '@rbp/types';
import { adminCan } from '@rbp/types';
import { Badge, Button } from '@rbp/ui';
import { cn } from '@rbp/utils';
import { useQueryClient } from '@tanstack/react-query';
import { BuildingIcon, LogOutIcon } from 'lucide-react';
import { Link, NavLink, Outlet } from 'react-router';
import { useAdminMe } from '../api/queries';
import { adminOnDemoData, useAdminKey } from '../lib/admin-key';
import { ROLE_LABELS } from '../lib/demo-logins';
import { AdminKeyGate } from './admin-key-gate';

/** Admin pages in the header, each shown only to roles that may use it. */
const ADMIN_NAV: { to: string; label: string; end?: boolean; permission: AdminPermission }[] = [
  { to: '/admin', label: 'Overview', end: true, permission: 'tenants.view' },
  { to: '/admin/tenants', label: 'Tenants', permission: 'tenants.view' },
  { to: '/admin/billing', label: 'Billing', permission: 'billing.view' },
  { to: '/admin/plans', label: 'Plans', permission: 'billing.manage' },
  { to: '/admin/announcements', label: 'Announcements', permission: 'tenants.view' },
  { to: '/admin/admins', label: 'Admins', permission: 'admins.manage' },
];

/** Platform admin frame: outside the tenant shell and login; an admin session is the only gate. */
export function AdminLayout() {
  const key = useAdminKey((s) => s.key);
  const lock = useAdminKey((s) => s.lock);
  const me = useAdminMe().data;
  const qc = useQueryClient();

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b bg-card/95 backdrop-blur print:hidden">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4">
          <Link to="/admin" className="flex shrink-0 items-center gap-2 font-semibold">
            <BuildingIcon className="size-5 text-primary" aria-hidden />
            <span className="hidden lg:inline">RBP Platform Admin</span>
            <span className="sr-only lg:hidden">RBP Platform Admin</span>
          </Link>
          <Badge variant="outline" className="hidden font-mono text-[11px] md:inline-flex">
            {adminOnDemoData(key) ? 'demo data' : 'live API'}
          </Badge>
          {key && me && (
            <nav className="flex min-w-0 items-center gap-1 overflow-x-auto" aria-label="Admin">
              {ADMIN_NAV.filter((l) => adminCan(me.role, l.permission)).map((l) => (
                <NavLink
                  key={l.to}
                  to={l.to}
                  end={l.end ?? false}
                  className={({ isActive }) =>
                    cn(
                      'rounded-md px-2.5 py-1.5 text-sm whitespace-nowrap focus-ring hover:bg-accent',
                      isActive && 'bg-accent font-medium',
                    )
                  }
                >
                  {l.label}
                </NavLink>
              ))}
            </nav>
          )}
          {key && (
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {me && (
                <span className="hidden text-right text-xs leading-tight sm:block">
                  <span className="block font-medium">{me.name}</span>
                  <span className="text-muted-foreground">{ROLE_LABELS[me.role]}</span>
                </span>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  lock();
                  qc.removeQueries({ queryKey: ['admin'] });
                }}
              >
                <LogOutIcon aria-hidden />
                Sign out
              </Button>
            </div>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{key ? <Outlet /> : <AdminKeyGate />}</main>
    </div>
  );
}
