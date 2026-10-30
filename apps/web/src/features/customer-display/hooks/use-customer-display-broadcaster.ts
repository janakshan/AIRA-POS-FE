import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { useMe } from '@/features/auth/api/queries';
import { useCart } from '@/features/pos/hooks/use-cart';
import {
  createDisplayChannel,
  type DisplayChannel,
  type DisplayState,
  HEARTBEAT_MS,
} from '../lib/channel';
import { applyDisplayOptions, buildDisplayCart, buildDisplayState } from '../lib/snapshot';
import { useDisplayStore } from '../store/display-store';
import { useDisplayOptions } from './use-display-options';

/** Debounce for bursts (barcode scans, holding +): the customer never sees half a change. */
const SEND_DELAY_MS = 80;

/**
 * POS side of the customer display: turns the cart, payment and last sale into a display state
 * and posts it to the display window on every change, on request, and as a heartbeat.
 * Costs nothing when no display is open (a BroadcastChannel with no listeners).
 */
export function useCustomerDisplayBroadcaster() {
  const { t, i18n } = useTranslation('customerDisplay');
  const { data: me } = useMe();
  const cart = useCart();
  const payment = useDisplayStore((s) => s.payment);
  const thanks = useDisplayStore((s) => s.thanks);
  const lang = i18n.language;
  const name = me?.tenant.name ?? '';
  const logoText = me?.tenant.branding.logoText ?? '';
  const options = useDisplayOptions();

  const displayCart = useMemo(
    () =>
      buildDisplayCart(cart, lang, localeFor(lang), {
        discount: t('discount'),
        serviceCharge: t('serviceCharge'),
        tax: t('tax'),
      }),
    // `cart` is a new object every render; these are the parts the display shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cart.lines, cart.totals, cart.lastTouchedId, lang, t],
  );

  const state = useMemo<DisplayState>(
    () =>
      applyDisplayOptions(
        buildDisplayState({
          cart: displayCart,
          payment,
          thanks,
          lang,
          business: { name, logoText },
        }),
        options,
      ),
    [displayCart, payment, thanks, lang, name, logoText, options],
  );

  const channel = useRef<DisplayChannel | null>(null);
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  }, [state]);
  const send = useRef(() => {});

  useEffect(() => {
    const ch = createDisplayChannel();
    const source = crypto.randomUUID();
    let activeAt = Date.now();
    channel.current = ch;
    send.current = () => ch.post({ v: 1, kind: 'state', source, activeAt, state: latest.current });
    const unsubscribe = ch.subscribe((m) => {
      if (m.kind === 'hello') send.current();
    });
    const heartbeat = setInterval(() => send.current(), HEARTBEAT_MS);
    // The cashier is using this window: it takes over the display from any other POS tab.
    const onActive = () => {
      const wasBehind = Date.now() - activeAt > 1_000;
      activeAt = Date.now();
      if (wasBehind) send.current();
    };
    const opts = { capture: true, passive: true } as const;
    window.addEventListener('pointerdown', onActive, opts);
    window.addEventListener('keydown', onActive, opts);
    window.addEventListener('focus', onActive);
    // Tab closed, or the cashier left the POS screen: tell the display straight away.
    const bye = () => ch.post({ v: 1, kind: 'bye', source });
    window.addEventListener('pagehide', bye);
    return () => {
      window.removeEventListener('pointerdown', onActive, opts);
      window.removeEventListener('keydown', onActive, opts);
      window.removeEventListener('focus', onActive);
      window.removeEventListener('pagehide', bye);
      clearInterval(heartbeat);
      unsubscribe();
      bye();
      ch.close();
      channel.current = null;
      send.current = () => {};
    };
  }, []);

  useEffect(() => {
    const id = setTimeout(() => send.current(), SEND_DELAY_MS);
    return () => clearTimeout(id);
  }, [state]);
}
