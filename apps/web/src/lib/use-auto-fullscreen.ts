import { useCallback, useEffect, useState } from 'react';

// Safari (incl. iPad) still only ships the webkit-prefixed Fullscreen API.
type WebkitDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type WebkitElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };

const doc = () => document as WebkitDocument;

export function fullscreenSupported(): boolean {
  return Boolean(doc().fullscreenEnabled ?? doc().webkitFullscreenEnabled);
}

export function isFullscreen(): boolean {
  return Boolean(doc().fullscreenElement ?? doc().webkitFullscreenElement);
}

/** Must run inside a user gesture (click, tap, key press); browsers reject it otherwise. */
export function enterFullscreen(): void {
  const el = document.documentElement as WebkitElement;
  const request = el.requestFullscreen?.bind(el) ?? el.webkitRequestFullscreen?.bind(el);
  void Promise.resolve(request?.()).catch(() => {});
}

export function exitFullscreen(): void {
  const d = doc();
  const exit = d.exitFullscreen?.bind(d) ?? d.webkitExitFullscreen?.bind(d);
  void Promise.resolve(exit?.()).catch(() => {});
}

/**
 * Goes full screen on the first click/tap/key press after the app opens (a page can't do it
 * on load). Armed once per load: if the user leaves full screen, we don't force them back.
 */
export function useAutoFullscreen() {
  useEffect(() => {
    if (!fullscreenSupported() || isFullscreen()) return;
    const opts = { capture: true } as const;
    const disarm = () => {
      window.removeEventListener('pointerup', onGesture, opts);
      window.removeEventListener('keydown', onGesture, opts);
    };
    function onGesture(e: Event) {
      // Esc doesn't count as a user activation; wait for a real one.
      if (e instanceof KeyboardEvent && e.key === 'Escape') return;
      disarm();
      if (!isFullscreen()) enterFullscreen();
    }
    window.addEventListener('pointerup', onGesture, opts);
    window.addEventListener('keydown', onGesture, opts);
    return disarm;
  }, []);
}

/** Current full-screen state plus a toggle, kept in sync with Esc / F11 exits. */
export function useFullscreen() {
  const [active, setActive] = useState(isFullscreen);
  useEffect(() => {
    const sync = () => setActive(isFullscreen());
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, []);
  const toggle = useCallback(() => (isFullscreen() ? exitFullscreen() : enterFullscreen()), []);
  return { active, supported: fullscreenSupported(), toggle };
}
