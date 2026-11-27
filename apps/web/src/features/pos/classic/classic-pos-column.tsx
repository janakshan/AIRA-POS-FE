import { ClassicButton } from '@rbp/ui';
import { cn } from '@rbp/utils';
import { ClipboardListIcon, PlusCircleIcon, WrenchIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { useOrders } from '../api/orders';

/**
 * Column buttons share the height so the whole column (and CASH) always fits on screen. Wide
 * column: the icon above the label. The narrow column (lg) has no room beside two-line labels,
 * so icons hide there; the tablet/phone row shows them beside the label.
 */
// Short screens (e.g. a 1366×768 till with the browser bar, ~650px tall) can't fit ten stacked
// icon-over-label buttons: put the icon beside the label so every button, CASH included, fits.
export const COLUMN_BUTTON =
  'min-h-12 flex-1 lg:max-xl:[&_svg]:hidden xl:[@media(min-height:801px)]:flex-col xl:[@media(min-height:801px)]:gap-1 xl:[&_svg]:size-6 [@media(max-height:800px)]:min-h-10 [@media(max-height:800px)]:py-1 [@media(max-height:800px)]:text-base [@media(max-height:800px)]:[&_svg]:size-5!';

/**
 * The right-hand column. Without `leading`: New Sale and Current Sales on top (the till refreshes
 * itself, see usePosLiveSync), then the screen's own buttons, then Tools, then the footer. With
 * `leading` (the sale screen): Tools, the leading buttons, New Sale, Current Sales, the screen's
 * buttons (Add to Table), then the footer (CASH) at the bottom.
 */
export function ClassicPosColumn({
  onNewSale,
  leading,
  children,
  footer,
}: {
  /** On the sale screen New Sale clears the draft; elsewhere it opens the sale screen. */
  onNewSale?: () => void;
  /** Above New Sale (and below Tools, which then moves to the top). */
  leading?: ReactNode;
  children?: ReactNode;
  /** Below Tools, at the very bottom (CASH). */
  footer?: ReactNode;
}) {
  const { t } = useTranslation('pos');
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const held = useOrders({ status: 'HELD', pageSize: 1 }).data?.total ?? 0;

  const tools = (
    <ClassicButton
      tone="tools"
      className={COLUMN_BUTTON}
      selected={pathname === '/pos/tools'}
      onClick={() => navigate('/pos/tools')}
    >
      <WrenchIcon aria-hidden />
      {t('classic.tools')}
    </ClassicButton>
  );
  const divider = <div className="h-px shrink-0 bg-foreground/20 max-lg:hidden" aria-hidden />;

  return (
    <>
      {leading && (
        <>
          {tools}
          {leading}
          {divider}
        </>
      )}
      <ClassicButton
        tone="newSale"
        className={COLUMN_BUTTON}
        onClick={onNewSale ?? (() => navigate('/pos'))}
      >
        <PlusCircleIcon aria-hidden />
        {t('classic.newSale')}
      </ClassicButton>
      <ClassicButton
        tone="current"
        selected={pathname === '/pos/current'}
        className={cn(COLUMN_BUTTON, 'relative')}
        onClick={() => navigate('/pos/current')}
      >
        <ClipboardListIcon aria-hidden />
        {t('classic.currentSales')}
        {held > 0 && (
          // Blinks while sales are waiting, so a parked bill isn't forgotten (off with reduced
          // motion). Inside the corner on the scrolling row (it'd be clipped), outside in the column.
          <span className="absolute top-1 right-1 flex lg:-top-1.5 lg:-right-1.5">
            <span
              aria-hidden
              className="absolute inset-0 rounded-full bg-classic-cancel opacity-75 motion-safe:animate-ping"
            />
            <span className="relative flex min-w-6 items-center justify-center rounded-full bg-classic-cancel px-1 text-sm text-classic-cancel-fg tabular motion-safe:animate-pulse">
              {held}
            </span>
          </span>
        )}
      </ClassicButton>
      {!leading && divider}
      {children}
      {!leading && tools}
      {footer}
      {/* No screen buttons: keep the others their usual size instead of stretching. */}
      {!leading && !children && !footer && <div className="flex-[6] max-lg:hidden" aria-hidden />}
    </>
  );
}
