import { AnnouncementBanner } from '@/components/announcement-banner';
import { ClassicButton } from '@rbp/ui';
import { ArrowLeftIcon, HomeIcon, ShoppingCartIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { useAccess } from '@/features/auth/hooks/use-access';
import { ALL_NAV_ITEMS } from '@/navigation/nav-config';
import { ClassicFrame } from './classic/classic-frame';

const POS_ITEM = ALL_NAV_ITEMS.find((i) => i.key === 'retailPos');

/** The open screen's name for the big header title (falls back to the app name). */
function useScreenTitle() {
  const { t } = useTranslation('nav');
  const { pathname } = useLocation();
  if (pathname === '/') return t('common:uiMode.home');
  const item = [...ALL_NAV_ITEMS]
    .sort((a, b) => b.path.length - a.path.length)
    .find((i) => pathname === i.path || pathname.startsWith(`${i.path}/`));
  return item ? t(`items.${item.key}`) : t('common:appName');
}

/**
 * Classic back office (old "Venmean Editor"): no sidebar. Home is a page of big tiles; every
 * other screen keeps Home / Sales / Back in the grey column so nobody gets lost (Home has none).
 */
export function ClassicShell() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { check } = useAccess();
  const title = useScreenTitle();

  return (
    <ClassicFrame
      title={title}
      mainClassName="overflow-y-auto"
      // Home itself needs no column: its tiles go everywhere, and there's nowhere to go back to.
      column={
        pathname === '/' ? undefined : (
          <>
            <ClassicButton tone="current" onClick={() => navigate('/')}>
              <HomeIcon aria-hidden /> {t('uiMode.home')}
            </ClassicButton>
            {POS_ITEM && check(POS_ITEM).allowed && (
              <ClassicButton tone="newSale" onClick={() => navigate('/pos')}>
                <ShoppingCartIcon aria-hidden /> {t('uiMode.newSale')}
              </ClassicButton>
            )}
            <ClassicButton tone="tools" className="mt-auto" onClick={() => navigate(-1)}>
              <ArrowLeftIcon aria-hidden /> {t('actions.back')}
            </ClassicButton>
          </>
        )
      }
    >
      <AnnouncementBanner />
      <div className="mx-auto w-full max-w-[1400px] p-page">
        <Outlet />
      </div>
    </ClassicFrame>
  );
}
