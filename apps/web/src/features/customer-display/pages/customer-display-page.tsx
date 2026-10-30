import { Maximize2Icon } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useMe } from '@/features/auth/api/queries';
import { useFullscreen } from '@/lib/use-auto-fullscreen';
import { CartLinesView, IdleView, PaymentView, ThanksView } from '../components/display-views';
import { useDisplayOptions } from '../hooks/use-display-options';
import { useDisplayState } from '../hooks/use-display-state';
import { DISPLAY_SETTINGS_KEY, useDisplaySettings } from '../store/display-settings-store';

/** Settings are changed in the POS window; pick them up here without a reload. */
function useSettingsFromOtherWindow() {
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === DISPLAY_SETTINGS_KEY) void useDisplaySettings.persist.rehydrate();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
}

/** Keep the customer screen from dimming or sleeping between sales. */
function useScreenWakeLock() {
  useEffect(() => {
    type WakeLock = { release: () => Promise<void> };
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLock> };
    };
    if (!nav.wakeLock) return;
    let lock: WakeLock | null = null;
    const acquire = () => {
      if (document.visibilityState !== 'visible') return;
      nav.wakeLock
        ?.request('screen')
        .then((l) => (lock = l))
        .catch(() => {});
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release().catch(() => {});
    };
  }, []);
}

/**
 * Customer-facing display (second screen on dual-screen terminals). Read-only: it renders
 * whatever the POS window broadcasts and follows the cashier's language.
 */
export function CustomerDisplayPage() {
  const { t, i18n } = useTranslation('customerDisplay');
  const { data: me } = useMe();
  const state = useDisplayState();
  const settings = useDisplaySettings();
  const fullscreen = useFullscreen();
  useSettingsFromOtherWindow();
  useScreenWakeLock();

  const lang = state?.lang;
  useEffect(() => {
    if (lang && i18n.language !== lang) void i18n.changeLanguage(lang);
  }, [lang, i18n]);

  useEffect(() => {
    document.title = t('title');
  }, [t]);

  const business = state?.business ?? {
    name: me?.tenant.name ?? '',
    logoText: me?.tenant.branding.logoText ?? '',
  };
  const phase = state?.phase ?? 'idle';
  // Until the POS answers, go by the shop's choices as this window last loaded them.
  const options = useDisplayOptions();
  const show = state?.show ?? {
    slides: options.showSlides,
    qr: options.showQr,
    off: !options.enabled,
  };

  // Turned off by the owner: close this window (it was opened by the POS, so it may).
  useEffect(() => {
    if (show.off) window.close();
  }, [show.off]);
  if (show.off) return <main className="h-dvh cursor-none bg-black" data-phase="off" />;

  return (
    <main
      className="relative h-dvh cursor-none overflow-hidden bg-background text-foreground select-none"
      data-phase={phase}
    >
      {phase === 'thanks' && state?.thanks ? (
        <ThanksView thanks={state.thanks} business={business} />
      ) : phase === 'payment' && state?.payment && state.cart ? (
        <PaymentView
          payment={state.payment}
          cart={state.cart}
          business={business}
          settings={settings}
          allowQr={show.qr}
        />
      ) : phase === 'cart' && state?.cart ? (
        <CartLinesView cart={state.cart} business={business} />
      ) : (
        <IdleView business={business} settings={settings} showSlides={show.slides} />
      )}
      {fullscreen.supported && !fullscreen.active && (
        // The browser only allows full screen after a tap on this window.
        <button
          type="button"
          onClick={fullscreen.toggle}
          className="absolute bottom-4 left-1/2 flex -translate-x-1/2 cursor-pointer items-center gap-2 rounded-full bg-foreground/80 px-4 py-2 text-sm text-background"
        >
          <Maximize2Icon className="size-4" /> {t('tapFullscreen')}
        </button>
      )}
    </main>
  );
}
