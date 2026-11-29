import { ClassicButton, type ClassicTone } from '@rbp/ui';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Screen } from '@/components/screen';
import { HomeRoute } from '@/features/system/home-route';
import { NeedsApiBadge } from '@/components/needs-api';
import { useVisibleNav } from '@/layouts/components/use-visible-nav';
import { usePalette } from './use-palette';

/** One colour per menu group, from the old action palette, so each area is found by colour. */
const GROUP_TONES: ClassicTone[] = [
  'newSale',
  'current',
  'find',
  'customer',
  'refresh',
  'table',
  'cash',
  'subcategory',
  'tools',
  'takeaway',
];

/**
 * "By meaning" palette: Sales stays solid primary blue (the main job); every other group gets its
 * own tint hue. Settings is neutral.
 */
const GROUP_HUES: Record<string, number | null> = {
  catalog: 75,
  customers: 195,
  inventory: 300,
  purchasing: 40,
  production: 350,
  wholesale: 225,
  staff: 110,
  reports: 320,
  settings: null,
};

/**
 * Classic home (the old Editor's "Data Management" page): every screen this login may open as a
 * big coloured tile, grouped like the menu. Staff who can only sell go straight to the POS.
 */
export function ClassicHomePage() {
  const { t } = useTranslation('nav');
  const navigate = useNavigate();
  const groups = useVisibleNav();
  const semantic = usePalette() === 'semantic';
  const onlyPos = groups.every((g) => g.items.every((i) => i.fullscreen));
  if (onlyPos) return <HomeRoute />;

  return (
    <Screen id="CLS-HOME" title={t('common:uiMode.home')} className="space-y-section">
      <div className="space-y-6">
        {groups.map((group, gi) => {
          const Icon = group.icon;
          return (
            <section key={group.key} aria-labelledby={`classic-group-${group.key}`}>
              <h2
                id={`classic-group-${group.key}`}
                className="mb-2 flex items-center gap-2 text-xl font-bold"
              >
                <Icon className="size-6" aria-hidden /> {t(`groups.${group.key}`)}
              </h2>
              <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {group.items.flatMap((item) => {
                  const isPos = item.key === 'retailPos' || item.key === 'restaurantPos';
                  const tile = (
                    <li key={item.key}>
                      <ClassicButton
                        {...tileProps(group.key, gi, semantic)}
                        onClick={() => navigate(item.path)}
                      >
                        <span className="flex flex-col items-center gap-1">
                          {/* The till's way in reads as what it's for (A-357). */}
                          {isPos ? t('common:uiMode.newSale') : t(`items.${item.key}`)}
                          {item.pending && <NeedsApiBadge />}
                        </span>
                      </ClassicButton>
                    </li>
                  );
                  // Right after New Sale: the open bills, held and phone orders (A-362).
                  return isPos && !item.pending
                    ? [
                        tile,
                        <li key="currentSales">
                          <ClassicButton
                            {...tileProps(group.key, gi, semantic)}
                            onClick={() => navigate('/pos/current')}
                          >
                            {t('pos:classic.currentSales')}
                          </ClassicButton>
                        </li>,
                      ]
                    : [tile];
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </Screen>
  );
}

/** Tile colour for a group: the old action colours, or a per-group tint under "by meaning". */
function tileProps(groupKey: string, index: number, semantic: boolean) {
  const base = 'h-24 w-full text-xl';
  if (!semantic) return { tone: GROUP_TONES[index % GROUP_TONES.length], className: base };
  if (groupKey === 'sales') return { tone: 'newSale' as const, className: base };
  const hue = GROUP_HUES[groupKey];
  return {
    tone: 'plain' as const,
    className: `${base} classic-group-tile`,
    style: { '--group-hue': hue ?? 260, '--group-chroma': hue == null ? 0 : 1 } as CSSProperties,
  };
}
