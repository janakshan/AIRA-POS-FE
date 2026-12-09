import type { RequestDoneInfo } from '../client';

/**
 * Online, slow or offline (offline plan §5.2, FRONTEND_TICKET_OFFLINE_04). The till works offline
 * when the browser says so, when requests keep failing or crawling, or when the cashier chooses
 * "Work offline". It comes back only after the server has answered well for a while, so it never
 * flips back and forth during a sale, and never while a payment is being saved.
 */
export type ConnectionStatus = 'online' | 'offline';

/** Why the till is offline. */
export type OfflineReason = 'browser' | 'slow' | 'unreachable' | 'manual';

export interface ConnectionThresholds {
  /** An answer slower than this counts as a strike. */
  slowMs: number;
  /** This many strikes in a row → offline. */
  strikes: number;
  /** Back online after the probe has succeeded for this long. */
  recoverMs: number;
  /** How often to probe while offline. */
  probeEveryMs: number;
}

/**
 * Starting values, not a client decision (plan §5.2): adjusted after the first shop uses it.
 * If the till goes offline too easily the limits go up; if cashiers wait too long, down.
 */
export const DEFAULT_CONNECTION_THRESHOLDS: ConnectionThresholds = {
  slowMs: 5_000,
  strikes: 3,
  recoverMs: 60_000,
  probeEveryMs: 10_000,
};

export interface ConnectionState {
  status: ConnectionStatus;
  reason: OfflineReason | null;
  /** When the current status began (ms since epoch). */
  since: number;
  /** Bad answers in a row. */
  strikes: number;
  /** While offline: since when every probe has succeeded (null = the last one failed). */
  goodSince: number | null;
  /** The cashier chose "Work offline". */
  manual: boolean;
  /** What `navigator.onLine` last said. */
  browserOnline: boolean;
  /** The last time the server answered at all (null = not since start). */
  lastAnswerAt: number | null;
}

export interface ConnectionMonitorOptions {
  thresholds?: Partial<ConnectionThresholds>;
  /** Cheap request to the server (`GET /health`); resolves true when it answered in time. */
  probe: () => Promise<boolean>;
  browserOnline?: boolean;
  now?: () => number;
  /** Timer functions, replaceable in tests. */
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

export interface ConnectionMonitor {
  getState(): ConnectionState;
  subscribe(listener: (state: ConnectionState) => void): () => void;
  /** Feed every finished request here (the api client's `onRequestDone`). */
  report(info: Pick<RequestDoneInfo, 'ms' | 'outcome' | 'status'>): void;
  setBrowserOnline(online: boolean): void;
  setManualOffline(manual: boolean): void;
  /**
   * Hold the current status while something must not see it change (a payment being saved).
   * Going offline still happens (that is how a hung payment is taken over); going back online
   * waits until every hold is released. Returns the release function.
   */
  hold(): () => void;
  /** Run one probe now (e.g. "Try again" button). */
  probeNow(): Promise<void>;
  stop(): void;
}

export function createConnectionMonitor(options: ConnectionMonitorOptions): ConnectionMonitor {
  const t: ConnectionThresholds = { ...DEFAULT_CONNECTION_THRESHOLDS, ...options.thresholds };
  const now = options.now ?? (() => Date.now());
  const setIntervalFn =
    options.setInterval ?? ((fn: () => void, ms: number) => globalThis.setInterval(fn, ms));
  const clearIntervalFn =
    options.clearInterval ??
    ((h: unknown) => globalThis.clearInterval(h as ReturnType<typeof setInterval>));

  const browserOnline = options.browserOnline ?? true;
  let state: ConnectionState = {
    status: browserOnline ? 'online' : 'offline',
    reason: browserOnline ? null : 'browser',
    since: now(),
    strikes: 0,
    goodSince: null,
    manual: false,
    browserOnline,
    lastAnswerAt: null,
  };
  const listeners = new Set<(s: ConnectionState) => void>();
  let holds = 0;
  let probing = false;
  let timer: unknown = null;

  const set = (patch: Partial<ConnectionState>) => {
    const next = { ...state, ...patch };
    if (next.status !== state.status) next.since = now();
    const changed = (Object.keys(next) as (keyof ConnectionState)[]).some(
      (k) => next[k] !== state[k],
    );
    state = next;
    if (changed) for (const l of listeners) l(state);
    schedule();
  };

  // Offline before the server ever answered in this session (the app was opened with no line
  // while the browser still said "online"): nothing says the line flaps, so one good probe is
  // enough to come back (FRONTEND_TICKET_OFFLINE_18: ~80 s before uploads after an offline reload).
  let neverAnswered = false;

  const goOffline = (reason: OfflineReason) => {
    if (state.status === 'offline' && state.reason === reason) return;
    if (state.status !== 'offline') neverAnswered = state.lastAnswerAt === null;
    set({ status: 'offline', reason, goodSince: null });
  };

  const maybeRecover = () => {
    if (state.status !== 'offline' || state.manual || !state.browserOnline || holds > 0) return;
    if (state.goodSince === null) return;
    // Offline because the browser said so, or by choice: one good probe is enough. A slow or
    // dead connection must prove itself for recoverMs first.
    const wait =
      state.reason === 'browser' || state.reason === 'manual' || neverAnswered ? 0 : t.recoverMs;
    if (now() - state.goodSince >= wait) set({ status: 'online', reason: null, strikes: 0 });
  };

  async function runProbe() {
    if (probing) return;
    probing = true;
    try {
      const ok = await options.probe().catch(() => false);
      if (ok) set({ goodSince: state.goodSince ?? now(), lastAnswerAt: now() });
      else set({ goodSince: null });
      maybeRecover();
    } finally {
      probing = false;
    }
  }

  function schedule() {
    const wanted = state.status === 'offline' && !state.manual && state.browserOnline;
    if (wanted && timer === null) {
      timer = setIntervalFn(() => void runProbe(), t.probeEveryMs);
    } else if (!wanted && timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    report({ ms, outcome, status }) {
      const answered = outcome === 'answered';
      // A proxy error (502 / 503 / 504) means the server behind it isn't answering.
      const serverDown = answered && !!status && status >= 502 && status <= 504;
      const bad = !answered || serverDown || ms > t.slowMs;
      if (answered && !serverDown) set({ lastAnswerAt: now() });
      if (state.status === 'offline') return; // probes decide the way back
      if (!bad) {
        if (state.strikes) set({ strikes: 0 });
        return;
      }
      const strikes = state.strikes + 1;
      if (strikes < t.strikes) {
        set({ strikes });
        return;
      }
      set({ strikes });
      goOffline(outcome === 'network' || serverDown ? 'unreachable' : 'slow');
    },
    setBrowserOnline(online) {
      if (online === state.browserOnline) return;
      if (!online) {
        set({ browserOnline: false });
        if (!state.manual) goOffline('browser');
        return;
      }
      set({ browserOnline: true, goodSince: null });
      if (state.status === 'offline') void runProbe();
    },
    setManualOffline(manual) {
      if (manual === state.manual) return;
      if (manual) {
        set({ manual: true });
        goOffline('manual');
        return;
      }
      set({ manual: false, goodSince: null });
      if (!state.browserOnline) {
        goOffline('browser');
        return;
      }
      void runProbe();
    },
    hold() {
      holds++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds--;
        maybeRecover();
      };
    },
    probeNow: runProbe,
    stop() {
      if (timer !== null) clearIntervalFn(timer);
      timer = null;
      listeners.clear();
    },
  };
}
