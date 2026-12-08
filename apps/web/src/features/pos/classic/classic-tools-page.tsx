import { ClassicButton } from '@rbp/ui';
import {
  CalculatorIcon,
  FileBarChartIcon,
  HistoryIcon,
  LayoutDashboardIcon,
  ListOrderedIcon,
  RotateCcwIcon,
  SettingsIcon,
  UtensilsIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { NeedsApi } from '@/components/needs-api';
import { Screen } from '@/components/screen';
import { WhenOpen } from '@/components/when-open';
import { useAccess } from '@/features/auth/hooks/use-access';
import { XReportDialog } from '@/features/day-end/components/x-report-dialog';
import { ClassicFrame } from '@/layouts/classic/classic-frame';
import { ALL_NAV_ITEMS } from '@/navigation/nav-config';
import { PosDialogs } from '../components/pos-dialogs';
import { usePosController } from '../hooks/use-pos-controller';
import { CalculatorDialog } from './calculator-dialog';
import { ClassicPosColumn } from './classic-pos-column';
import { useClassicReports } from './classic-reports';

const ORDERS_ITEM = ALL_NAV_ITEMS.find((i) => i.key === 'orders');
const STAFF_MEALS_ITEM = ALL_NAV_ITEMS.find((i) => i.key === 'staffMeals');
const SETTINGS_ITEM = ALL_NAV_ITEMS.find((i) => i.key === 'business');

/**
 * Classic Tools (old frmTools): big tiles for the till's back-room jobs. Each opens the same
 * dialog or screen the Modern POS uses (bills and returns, sales list, reports, settings),
 * plus a till calculator.
 */
export function ClassicToolsPage() {
  const { t } = useTranslation('pos');
  const navigate = useNavigate();
  const { check, can } = useAccess();
  const pos = usePosController({ shortcuts: 'classic', selling: false });
  const reports = useClassicReports();
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [xReportOpen, setXReportOpen] = useState(false);

  const tiles = [
    {
      key: 'bills',
      label: t('classic.checkBills'),
      icon: HistoryIcon,
      tone: 'current' as const,
      onClick: () => pos.setHistoryOpen(true),
    },
    {
      key: 'returns',
      label: t('classic.returnItems'),
      icon: RotateCcwIcon,
      tone: 'find' as const,
      onClick: () => pos.setHistoryOpen(true),
    },
    ...(ORDERS_ITEM && check(ORDERS_ITEM).allowed
      ? [
          {
            key: 'orders',
            label: t('nav:items.orders'),
            icon: ListOrderedIcon,
            tone: 'customer' as const,
            onClick: () => navigate(ORDERS_ITEM.path),
          },
        ]
      : []),
    ...(STAFF_MEALS_ITEM && check(STAFF_MEALS_ITEM).allowed
      ? [
          {
            key: 'staffMeals',
            label: t('nav:items.staffMeals'),
            icon: UtensilsIcon,
            tone: 'table' as const,
            onClick: () => navigate(STAFF_MEALS_ITEM.path),
          },
        ]
      : []),
    // POS-013 X report of this till's shift (A-421); Needs API until the server has it.
    ...(can('pos.drawer.open')
      ? [
          {
            key: 'xReport',
            label: t('tillReport.x.button'),
            icon: FileBarChartIcon,
            tone: 'customer' as const,
            onClick: () => setXReportOpen(true),
            capability: 'xReport' as const,
          },
        ]
      : []),
    // Classic Reports (A-370); hidden when this person can't open any report.
    ...(reports.length > 0
      ? [
          {
            key: 'reports',
            label: t('classic.reports'),
            icon: LayoutDashboardIcon,
            tone: 'refresh' as const,
            onClick: () => navigate('/pos/reports'),
          },
        ]
      : []),
    ...(SETTINGS_ITEM && check(SETTINGS_ITEM).allowed
      ? [
          {
            key: 'settings',
            label: t('classic.settings'),
            icon: SettingsIcon,
            tone: 'tools' as const,
            onClick: () => navigate(SETTINGS_ITEM.path),
          },
        ]
      : []),
    // Stand-alone till calculator (A-397); needs no permission, touches no sale.
    {
      key: 'calculator',
      label: t('calculator.title'),
      icon: CalculatorIcon,
      tone: 'dark' as const,
      onClick: () => setCalculatorOpen(true),
    },
  ];

  return (
    <ClassicFrame title={t('classic.tools')} column={<ClassicPosColumn />}>
      <Screen id="CLS-TOOLS" title={t('classic.tools')} className="p-4">
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {tiles.map((tile) => {
            const { key, label, icon: Icon, tone, onClick } = tile;
            const button = (
              <ClassicButton
                tone={tone}
                className="h-32 w-full flex-col text-2xl"
                onClick={onClick}
              >
                <Icon aria-hidden className="size-10!" />
                {label}
              </ClassicButton>
            );
            return (
              <li key={key}>
                {'capability' in tile && tile.capability ? (
                  <NeedsApi capability={tile.capability} className="w-full">
                    {button}
                  </NeedsApi>
                ) : (
                  button
                )}
              </li>
            );
          })}
        </ul>
      </Screen>
      <PosDialogs pos={pos} />
      <CalculatorDialog open={calculatorOpen} onOpenChange={setCalculatorOpen} />
      <WhenOpen open={xReportOpen}>
        <XReportDialog open={xReportOpen} onOpenChange={setXReportOpen} />
      </WhenOpen>
    </ClassicFrame>
  );
}
