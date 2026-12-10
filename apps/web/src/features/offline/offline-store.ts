import type { ConnectionState } from '@rbp/api-client';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { safeJsonStorage } from '@/lib/storage';

/**
 * What the screens show about offline selling (plan §5.5, §11): whether this device is an
 * offline till, the connection, what waits to upload, and whether the till is ready to sell
 * offline. `enabled` and `manual` are kept across reloads, so a till opened without internet
 * knows at once that it can sell from its copy (B1).
 */

export interface ReadyChecks {
  /** OFFLINE-10: the device is paired as an offline till (Settings → Devices code). */
  paired: boolean;
  /** OFFLINE-12 heartbeat: the server still lets this till sell offline. */
  allowed: boolean;
  /** OFFLINE-12 heartbeat: this app is at least the server's minimum version. */
  appVersion: boolean;
  /**
   * The till has a whole copy (the till, its settings and who is signed in) taken in the last
   * 24 h. Without it nothing can be sold offline (FRONTEND_TICKET_OFFLINE_09).
   */
  fresh: boolean;
  /** The till has a till code. */
  tillCode: boolean;
  /** Staff PIN checks are on the till (at least one manager). */
  pins: boolean;
  /** Advice only: the browser won't clear the copy to free space. */
  persisted: boolean;
  /** Advice only: opened as an installed app (a browser tab sells offline too). */
  installed: boolean;
}

export interface SyncProgress {
  syncing: boolean;
  pending: number;
  rejected: number;
  oldestPendingAt: string | null;
  /** The oldest waiting item is more than 24 h old (worked out at each count). */
  stale: boolean;
  lastPullAt: string | null;
  lastPushAt: string | null;
  lastError: string | null;
  /**
   * The server's per-till limit refused the copy (429): when it may be asked again (ISO). The
   * till keeps selling from the copy it has (FRONTEND_TICKET_OFFLINE_12).
   */
  copyRetryAt: string | null;
  /**
   * The till is open in another tab of this browser: that tab uploads (one tab only, Web Lock);
   * this one sells too, and its sales go up from there (FRONTEND_TICKET_OFFLINE_05).
   */
  otherTab: boolean;
}

interface OfflineUiState {
  /** Offline till of a business with offline selling on (from the last /me). */
  enabled: boolean;
  /**
   * OFFLINE-13: offline selling (or this till) was switched off while records still wait. The
   * till sells online only, but keeps uploading them (and sending heartbeats) until none wait.
   */
  draining: boolean;
  /** The cashier chose "Work offline". */
  manual: boolean;
  connection: Pick<ConnectionState, 'status' | 'reason' | 'since'>;
  sync: SyncProgress;
  ready: ReadyChecks;
  /** Who is selling (D18); null = the signed-in user. */
  activeEmployee: { id: string; fullName: string } | null;
  /** A new app version took over while this till was enabled: reload when the cashier chooses. */
  updateWaiting: boolean;
  /**
   * OFFLINE-12, from the last heartbeat: the server stopped this till selling offline (`OFF`), or
   * wants a newer app first (`UPDATE`). Kept across reloads, so it holds when opened offline.
   */
  serverBlock: 'OFF' | 'UPDATE' | null;
  setServerBlock: (block: OfflineUiState['serverBlock']) => void;
  setEnabled: (enabled: boolean) => void;
  setDraining: (draining: boolean) => void;
  setManual: (manual: boolean) => void;
  setConnection: (c: OfflineUiState['connection']) => void;
  setSync: (s: Partial<SyncProgress>) => void;
  setReady: (r: ReadyChecks) => void;
  setActiveEmployee: (e: OfflineUiState['activeEmployee']) => void;
  setUpdateWaiting: (waiting: boolean) => void;
}

export const NOT_READY: ReadyChecks = {
  paired: false,
  allowed: false,
  appVersion: false,
  fresh: false,
  tillCode: false,
  pins: false,
  persisted: false,
  installed: false,
};

export const useOfflineStore = create<OfflineUiState>()(
  persist(
    (set) => ({
      enabled: false,
      draining: false,
      manual: false,
      connection: { status: 'online', reason: null, since: Date.now() },
      sync: {
        syncing: false,
        pending: 0,
        rejected: 0,
        oldestPendingAt: null,
        stale: false,
        lastPullAt: null,
        lastPushAt: null,
        lastError: null,
        copyRetryAt: null,
        otherTab: false,
      },
      ready: NOT_READY,
      activeEmployee: null,
      updateWaiting: false,
      serverBlock: null,
      setServerBlock: (serverBlock) => set({ serverBlock }),
      setEnabled: (enabled) => set({ enabled }),
      setDraining: (draining) => set({ draining }),
      setManual: (manual) => set({ manual }),
      setConnection: (connection) => set({ connection }),
      setSync: (s) => set((state) => ({ sync: { ...state.sync, ...s } })),
      setReady: (ready) => set({ ready }),
      setActiveEmployee: (activeEmployee) => set({ activeEmployee }),
      setUpdateWaiting: (updateWaiting) => set({ updateWaiting }),
    }),
    {
      name: 'rbp.offline',
      storage: safeJsonStorage,
      partialize: ({ enabled, manual, serverBlock }) => ({ enabled, manual, serverBlock }),
    },
  ),
);

/**
 * The new service worker took over (plan §11, app updates with records waiting). An ordinary
 * device reloads at once, as before. An offline till never reloads by itself: the cashier may be
 * mid-sale, and the records waiting to upload were made by this version. It shows the new-version
 * banner instead, whose Reload waits until the uploads are done.
 */
export function onAppUpdated() {
  const state = useOfflineStore.getState();
  if (state.enabled) state.setUpdateWaiting(true);
  else window.location.reload();
}

/**
 * Items made on this offline till that haven't uploaded yet (waiting or refused); 0 on other
 * devices. Guards (sign out, location switch, device changes) warn while it isn't 0.
 */
export function useOfflineWaiting(): number {
  return useOfflineStore((s) => (s.enabled || s.draining ? s.sync.pending + s.sync.rejected : 0));
}

/** Sales older than this still on the till need a connection soon (FRONTEND_TICKET_OFFLINE_07). */
export const STALE_AFTER_MS = 24 * 60 * 60_000;

/** The oldest item waiting to upload on this offline till was made more than 24 hours ago. */
export function useStaleUploads(): boolean {
  return useOfflineStore((s) => s.enabled && s.sync.stale);
}

/** More items than this waiting on the till: connect it soon (FRONTEND_TICKET_OFFLINE_07). */
export const OUTBOX_WARN_AT = 500;

/** The till holds more than OUTBOX_WARN_AT items not uploaded (waiting or refused). */
export function useOutboxFull(): boolean {
  return useOfflineStore((s) => s.enabled && s.sync.pending + s.sync.rejected > OUTBOX_WARN_AT);
}

/** Checks that only advise: a till sells offline without them (FRONTEND_TICKET_OFFLINE_16). */
export const ADVICE_CHECKS = ['persisted', 'installed'] as const satisfies (keyof ReadyChecks)[];

/** Every check that matters passes; `persisted` / `installed` are advice only. */
export const isReady = (r: ReadyChecks) =>
  (Object.keys(r) as (keyof ReadyChecks)[]).every(
    (k) => r[k] || (ADVICE_CHECKS as readonly string[]).includes(k),
  );

/** Offline with no whole copy: nothing can be sold until the till is back online (OFFLINE-09). */
export function useNoOfflineCopy(): boolean {
  return useOfflineStore((s) => s.enabled && s.connection.status === 'offline' && !s.ready.fresh);
}
