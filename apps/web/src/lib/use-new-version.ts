import { useEffect, useState } from 'react';

const EVERY = 5 * 60_000;

/**
 * A-379: true once a newer build than this one is live (its /version.json says so). Checked
 * on start, every 5 minutes and whenever the screen comes back; a missing file (dev, tests) is ignored.
 */
export function useNewVersion(): boolean {
  const [newer, setNewer] = useState(false);
  useEffect(() => {
    if (newer) return;
    let stopped = false;
    const check = async () => {
      try {
        const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const { build } = (await res.json()) as { build?: string };
        if (!stopped && build && build !== __APP_BUILD__) setNewer(true);
      } catch {
        // Offline or not published: try again later.
      }
    };
    void check();
    const onVisible = () => document.visibilityState === 'visible' && void check();
    const id = window.setInterval(() => void check(), EVERY);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [newer]);
  return newer;
}
