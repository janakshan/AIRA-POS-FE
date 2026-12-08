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
  /** The copy was taken in the last 24 h. */
  fresh: boolean;
  /** The till has a till code. */
  tillCode: boolean;
  /** Staff PIN checks are on the till (at least one manager). */
  pins: boolean;
  /** The browser won't clear the copy to free space. */
  persisted: boolean;
  /** Opened as an installed app. */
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
}

interface OfflineUiState {
  /** Offline till of a business with offline selling on (from the last /me). */
  enabled: boolean;
  /** The cashier chose "Work offline". */
  manual: boolean;
  connection: Pick<ConnectionState, 'status' | 'reason' | 'since'>;
  sync: SyncProgress;
  ready: ReadyChecks;
  /** Who is selling (D18); null = the signed-in user. */
  activeEmployee: { id: string; fullName: string } | null;
  /** A new app version took over while this till was enabled: reload when the cashier chooses. */
  updateWaiting: boolean;
  setEnabled: (enabled: boolean) => void;
  setManual: (manual: boolean) => void;
  setConnection: (c: OfflineUiState['connection']) => void;
  setSync: (s: Partial<SyncProgress>) => void;
  setReady: (r: ReadyChecks) => void;
  setActiveEmployee: (e: OfflineUiState['activeEmployee']) => void;
  setUpdateWaiting: (waiting: boolean) => void;
}

export const NOT_READY: ReadyChecks = {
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
      },
      ready: NOT_READY,
      activeEmployee: null,
      updateWaiting: false,
      setEnabled: (enabled) => set({ enabled }),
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
      partialize: ({ enabled, manual }) => ({ enabled, manual }),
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
  return useOfflineStore((s) => (s.enabled ? s.sync.pending + s.sync.rejected : 0));
}

/** Sales older than this still on the till need a connection soon (FRONTEND_TICKET_OFFLINE_07). */
export const STALE_AFTER_MS = 24 * 60 * 60_000;

/** The oldest item waiting to upload on this offline till was made more than 24 hours ago. */
export function useStaleUploads(): boolean {
  return useOfflineStore((s) => s.enabled && s.sync.stale);
}

/** All five checks pass. */
export const isReady = (r: ReadyChecks) => Object.values(r).every(Boolean);
