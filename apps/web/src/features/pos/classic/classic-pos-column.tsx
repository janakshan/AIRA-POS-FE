import { ClassicButton } from '@rbp/ui';
import { ClipboardListIcon, PlusCircleIcon, WrenchIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';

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
  showNext = true,
  showCurrent = true,
  onCurrentSales,
  onTools,
  leading,
  children,
  footer,
}: {
  /** On the sale screen New Sale clears the draft; elsewhere it opens the sale screen. */
  onNewSale?: () => void;
  /**
   * Next Customer: on the sale screen only with a saved order nobody changed (A-341): an empty
   * till has nothing to move on from, and a new sale is cleared with Clear Sale.
   */
  showNext?: boolean;
  /** Current Sales: shown unless a screen hides it. */
  showCurrent?: boolean;
  /** The sale screen asks first when something isn't saved (A-360). */
  onCurrentSales?: () => void;
  /** The sale screen asks first when its saved order has no items left (A-384). */
  onTools?: () => void;
  /** Above New Sale (and below Tools, which then moves to the top). */
  leading?: ReactNode;
  children?: ReactNode;
  /** Below Tools, at the very bottom (CASH). */
  footer?: ReactNode;
}) {
  const { t } = useTranslation('pos');
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const tools = (
    <ClassicButton
      tone="tools"
      className={COLUMN_BUTTON}
      selected={pathname === '/pos/tools'}
      onClick={onTools ?? (() => navigate('/pos/tools'))}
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
      {showNext && (
        <ClassicButton
          tone="newSale"
          className={COLUMN_BUTTON}
          onClick={onNewSale ?? (() => navigate('/pos'))}
        >
          <PlusCircleIcon aria-hidden />
          {t('classic.newSale')}
        </ClassicButton>
      )}
      {showCurrent && (
        <ClassicButton
          tone="current"
          selected={pathname === '/pos/current'}
          className={COLUMN_BUTTON}
          onClick={onCurrentSales ?? (() => navigate('/pos/current'))}
        >
          <ClipboardListIcon aria-hidden />
          {t('classic.currentSales')}
        </ClassicButton>
      )}
      {!leading && divider}
      {children}
      {!leading && tools}
      {footer}
      {/* No screen buttons: keep the others their usual size instead of stretching. */}
      {!leading && !children && !footer && <div className="flex-[6] max-lg:hidden" aria-hidden />}
    </>
  );
}
