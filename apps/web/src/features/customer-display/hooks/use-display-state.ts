import { useEffect, useState } from 'react';
import { createDisplayChannel, type DisplayState, STALE_MS } from '../lib/channel';

interface Source {
  activeAt: number;
  lastSeen: number;
  state: DisplayState;
}

/** The POS window the cashier used most recently, among those still talking. */
export function pickSource(sources: Map<string, Source>, now: number): DisplayState | null {
  let best: Source | null = null;
  for (const s of sources.values()) {
    if (now - s.lastSeen > STALE_MS) continue;
    if (!best || s.activeAt > best.activeAt) best = s;
  }
  return best?.state ?? null;
}

/**
 * State to show, from the POS window the cashier is using. Other POS tabs (an old one left open)
 * are ignored, and a POS that closes or goes quiet drops back to the idle screen.
 */
export function useDisplayState(): DisplayState | null {
  const [state, setState] = useState<DisplayState | null>(null);
  useEffect(() => {
    const channel = createDisplayChannel();
    const sources = new Map<string, Source>();
    // Keep the business name and language when no POS is talking; just drop the sale.
    const update = () =>
      setState((prev) => {
        const next = pickSource(sources, Date.now());
        if (next) return next;
        return prev ? { ...prev, phase: 'idle', cart: null, payment: null, thanks: null } : prev;
      });
    const unsubscribe = channel.subscribe((m) => {
      if (m.kind === 'state') {
        sources.set(m.source, { activeAt: m.activeAt, lastSeen: Date.now(), state: m.state });
      } else if (m.kind === 'bye') {
        sources.delete(m.source);
      } else {
        return;
      }
      update();
    });
    channel.post({ v: 1, kind: 'hello' });
    const watchdog = setInterval(() => {
      const now = Date.now();
      for (const [id, s] of sources) if (now - s.lastSeen > STALE_MS) sources.delete(id);
      update();
      if (sources.size === 0) channel.post({ v: 1, kind: 'hello' });
    }, STALE_MS / 3);
    return () => {
      clearInterval(watchdog);
      unsubscribe();
      channel.close();
    };
  }, []);
  return state;
}
