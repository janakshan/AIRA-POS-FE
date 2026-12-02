import type { ClassicTone } from '@rbp/ui';
import {
  BanIcon,
  BarChart3Icon,
  InboxIcon,
  ListIcon,
  MapPinIcon,
  PackageIcon,
  ShieldCheckIcon,
  UsersIcon,
  type LucideIcon,
} from 'lucide-react';
import { useAccess } from '@/features/auth/hooks/use-access';
import { isPendingRelease } from '@/lib/integration';
import { ALL_NAV_ITEMS } from '@/navigation/nav-config';

/** The report screens, in the order the till shows them, with each tile's look. */
const REPORTS: { key: string; icon: LucideIcon; tone: ClassicTone }[] = [
  { key: 'salesReport', icon: BarChart3Icon, tone: 'current' },
  { key: 'productSales', icon: ListIcon, tone: 'find' },
  { key: 'locationSales', icon: MapPinIcon, tone: 'customer' },
  { key: 'inventoryReport', icon: PackageIcon, tone: 'table' },
  { key: 'voidsReport', icon: BanIcon, tone: 'newSale' },
  { key: 'staffReport', icon: UsersIcon, tone: 'takeaway' },
  { key: 'auditReport', icon: ShieldCheckIcon, tone: 'tools' },
  { key: 'drawerReport', icon: InboxIcon, tone: 'cash' },
];

/** The reports this person can open now: their role allows it and the server has it. */
export function useClassicReports() {
  const { check } = useAccess();
  return REPORTS.flatMap((r) => {
    const item = ALL_NAV_ITEMS.find((i) => i.key === r.key);
    return item && check(item).allowed && !isPendingRelease(item.release) ? [{ ...r, item }] : [];
  });
}
