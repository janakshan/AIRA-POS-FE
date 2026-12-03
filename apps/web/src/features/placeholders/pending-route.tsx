import { AccessDenied } from '@/components/access-denied';
import { useAccess } from '@/features/auth/hooks/use-access';
import type { NavItem } from '@/navigation/nav-config';
import { NeedsApiPage } from './needs-api-page';

/**
 * Route for a screen the server doesn't serve yet: the Needs API info page (what it will do and
 * which endpoints it needs). Until 2026-12-03 real mode opened the screen on demo data instead.
 */
export function PendingRoute({ item }: { item: NavItem }) {
  const { check, checkPending } = useAccess();
  const pending = checkPending(item);
  if (!pending.allowed && !check(item).allowed) return <AccessDenied result={pending} />;
  return <NeedsApiPage item={item} />;
}
