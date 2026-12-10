import {
  ApiError,
  createConnectionMonitor,
  createMemoryStore,
  createOfflineTill,
  isTillCode,
  type OfflineStore,
  pruneOld,
  pullChanges,
  pullSnapshot,
  pushOutbox,
  raiseNumbers,
  type RbpApi,
  type RequestDoneInfo,
  isApiError,
  retryAfterSeconds,
  retryRejected,
  withOfflineTill,
} from '@rbp/api-client';
import type {
  CashShift,
  MeResponse,
  OfflineEmployee,
  OutboxKind,
  SyncHeartbeatResponse,
  SyncTill,
  UploadRecord,
  UploadResult,
} from '@rbp/types';
import { onlineManager } from '@tanstack/react-query';
import { useSessionStore } from '@/stores/session-store';
import { createDexieStore } from './db';
import {
  isReady,
  NOT_READY,
  type ReadyChecks,
  STALE_AFTER_MS,
  useOfflineStore,
} from './offline-store';
import { checkOfflinePin } from './pin-check';

/**
 * The offline till, put together (plan §5, §11): the local copy, the till engine, the connection
 * monitor and the sync worker. `api` is what the app uses: the server while it answers, the till
 * while it doesn't. Nothing runs until `start()`, and only on an offline till.
 */

const SYNC_EVERY_MS = 60_000;
/** A full snapshot at least this often (prices, staff…), even if the changes feed works. */
const SNAPSHOT_EVERY_MS = 6 * 60 * 60_000;
const FRESH_MS = 24 * 60 * 60_000;
const LOCK = 'rbp-offline-sync';
/** Held by the first tab with the till open, for as long as it is open. */
const TAB_LOCK = 'rbp-offline-tab';
/** The server takes 4 heartbeats a minute per till: one every 20 s is plenty (OFFLINE-15). */
const HEARTBEAT_GAP_MS = 20_000;

interface HeartbeatPace {
  /** When this till last sent a heartbeat (any tab, any page load). */
  at: number;
  /** After a 429: not before this time. */
  notBefore: number;
}

const paceKey = (deviceId: string) => `rbp.offline.heartbeat.${deviceId}`;

function heartbeatPace(deviceId: string): HeartbeatPace {
  try {
    const raw = JSON.parse(
      globalThis.localStorage?.getItem(paceKey(deviceId)) ?? 'null',
    ) as Partial<HeartbeatPace> | null;
    return { at: Number(raw?.at) || 0, notBefore: Number(raw?.notBefore) || 0 };
  } catch {
    return { at: 0, notBefore: 0 };
  }
}

function setHeartbeatPace(deviceId: string, pace: HeartbeatPace) {
  try {
    globalThis.localStorage?.setItem(paceKey(deviceId), JSON.stringify(pace));
  } catch {
    // Storage full or blocked: the in-memory gap still applies.
  }
}
/** Another tab of this till held the sync lock: try again this soon. */
const LOCK_RETRY_MS = 5_000;
/** Upload kinds that change the till's shift: while one waits, the server's shift is older. */
const SHIFT_KINDS = new Set<OutboxKind>(['shiftOpen', 'cashEvent', 'shiftClose']);
/** Permissions that make an employee able to approve at the till (for the "ready" check). */
const MANAGER_PERMISSIONS = ['pos.order.void', 'pos.refund', 'pos.discount.apply'];

const appVersion = typeof __APP_BUILD__ === 'string' ? __APP_BUILD__ : 'dev';

function openStore(): OfflineStore {
  return typeof indexedDB === 'undefined' ? createMemoryStore() : createDexieStore();
}

/** Run with the cross-tab lock, so only one tab of this device syncs and numbers (plan §5.5). */
async function withLock<T>(work: () => Promise<T>): Promise<T | undefined> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) return work();
  return locks.request(LOCK, { ifAvailable: true }, async (lock) =>
    lock ? work() : undefined,
  ) as Promise<T | undefined>;
}

export function createOfflineRuntime(online: RbpApi) {
  const base = openStore();
  const ui = useOfflineStore;
  // The till's counts (header badge, banner, sign-out guard) follow each sale made offline at
  // once, not only at the next sync: refresh them whenever the outbox changes.
  let countTimer: ReturnType<typeof setTimeout> | null = null;
  const outboxChanged = () => {
    if (countTimer) return;
    countTimer = setTimeout(() => {
      countTimer = null;
      void refreshCounts().catch(() => undefined);
    }, 50);
  };
  const store: OfflineStore = {
    ...base,
    putOutbox: async (entry) => {
      await base.putOutbox(entry);
      outboxChanged();
    },
    removeOutbox: async (ids) => {
      await base.removeOutbox(ids);
      outboxChanged();
    },
  };
  const till = createOfflineTill({ store, appVersion, checkPin: checkOfflinePin });
  const monitor = createConnectionMonitor({
    probe: async () => {
      try {
        await online.system.health();
        return true;
      } catch {
        return false;
      }
    },
    browserOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
  });
  if (ui.getState().manual) monitor.setManualOffline(true);

  const isOffline = () => monitor.getState().status === 'offline';
  const api = withOfflineTill(online, till, {
    hold: () => monitor.hold(),
    // OFFLINE-11 / -10: an online write keeps the till's shift and numbers in step.
    shiftChanged: async (shift) => {
      if (await shiftRecordsWaiting()) return;
      await store.setWhole('currentShift', shift);
    },
    // OFFLINE-12: a till the server stopped (or that must update) doesn't sell offline.
    enabled: () => ui.getState().enabled && !ui.getState().serverBlock,
    offline: isOffline,
  });

  let timer: ReturnType<typeof setInterval> | null = null;
  let lastHeartbeatAt = 0;
  let heartbeatLater: ReturnType<typeof setTimeout> | null = null;
  let lockRetry: ReturnType<typeof setTimeout> | null = null;
  let started = false;
  let running: Promise<void> | null = null;
  const cleanups: (() => void)[] = [];

  async function refreshCounts() {
    const outbox = await store.outbox();
    const pending = outbox.filter((e) => e.status === 'pending');
    const oldest = pending.map((e) => e.record.createdAt).sort()[0] ?? null;
    ui.getState().setSync({
      pending: pending.length,
      rejected: outbox.length - pending.length,
      oldestPendingAt: oldest,
      stale: !!oldest && Date.now() - new Date(oldest).getTime() > STALE_AFTER_MS,
      lastPullAt: (await store.getMeta<string>('lastPullAt')) ?? null,
      lastPushAt: (await store.getMeta<string>('lastPushAt')) ?? null,
    });
  }

  /** The device this till is: the one chosen at sign-in, else the copy's (OFFLINE-15). */
  async function deviceIdNow(): Promise<string> {
    return (
      useSessionStore.getState().deviceId ??
      (await till.reads.me().catch(() => null))?.device?.id ??
      ''
    );
  }

  /**
   * OFFLINE-10: the key this till got when it was paired, when it was paired as this device.
   * Uploads and heartbeats go with it, so they don't depend on who is signed in.
   */
  async function deviceKeyFor(deviceId: string): Promise<string | undefined> {
    const saved = await store.getMeta<{ deviceId: string; key: string }>('deviceKey');
    return saved && saved.deviceId === deviceId && saved.key ? saved.key : undefined;
  }

  /** OFFLINE-14: active staff of this location whose PIN an offline till can't check yet. */
  async function staffWithoutPin(): Promise<OfflineEmployee[]> {
    const locationId = (await store.getWhole<MeResponse>('me'))?.currentLocation?.id;
    const employees = (await store.rows('employee')) as OfflineEmployee[];
    return employees
      .filter(
        (e) =>
          e.isActive &&
          !e.offlinePinCheck &&
          (!locationId || !e.locationIds.length || e.locationIds.includes(locationId)),
      )
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  async function shiftRecordsWaiting(): Promise<boolean> {
    return (await store.outbox()).some((e) => SHIFT_KINDS.has(e.kind));
  }

  async function checkReady(): Promise<ReadyChecks> {
    const lastPullAt = await store.getMeta<string>('lastPullAt');
    const tillInfo = await store.getWhole<SyncTill>('till');
    // A whole copy: the till, its settings and who is signed in (FRONTEND_TICKET_OFFLINE_09).
    const whole =
      !!tillInfo &&
      !!(await store.getWhole('me')) &&
      !!(await store.getWhole('posSettings')) &&
      !!(await store.getMeta<string>('generatedAt'));
    const employees = (await store.rows('employee')) as OfflineEmployee[];
    const persisted =
      typeof navigator !== 'undefined' && navigator.storage?.persisted
        ? await navigator.storage.persisted().catch(() => false)
        : false;
    const installed =
      typeof window !== 'undefined' && !!window.matchMedia?.('(display-mode: standalone)').matches;
    const block = ui.getState().serverBlock;
    const ready: ReadyChecks = {
      paired: (await store.getMeta<boolean>('paired')) === true,
      allowed: block !== 'OFF',
      appVersion: block !== 'UPDATE',
      fresh: whole && !!lastPullAt && Date.now() - new Date(lastPullAt).getTime() < FRESH_MS,
      tillCode: !!tillInfo?.offlineTill && isTillCode(tillInfo.tillCode),
      pins: employees.some(
        (e) =>
          e.isActive &&
          !!e.offlinePinCheck &&
          MANAGER_PERMISSIONS.some((p) => e.permissions.includes(p)),
      ),
      persisted,
      installed,
    };
    ui.getState().setReady(ready);
    return ready;
  }

  /**
   * OFFLINE-12: do what the server's heartbeat answer says. Stopped or too old: no more selling
   * offline (what waits still uploads). A new snapshot when asked.
   */
  async function followHeartbeat(answer: SyncHeartbeatResponse) {
    const block =
      !answer.offlineSelling || !answer.offlineTill
        ? 'OFF'
        : answer.minAppVersion && olderThan(appVersion, answer.minAppVersion)
          ? 'UPDATE'
          : null;
    if (block !== ui.getState().serverBlock) ui.getState().setServerBlock(block);
    // OFFLINE-15: online sales move the till's series on the server too.
    await raiseNumbers(store, answer.lastNumbers);
    // A till switched off gets no copy any more (403): it only uploads what waits (OFFLINE-13).
    if (answer.resnapshot && !ui.getState().draining) {
      await pullSnapshot(online.sync, store, undefined, { fresh: true });
    }
    await checkReady();
  }

  /**
   * OFFLINE-10 "Pair this till": trade the code from Settings → Devices for the device key, then
   * take a full copy. The key is kept for syncing without a signed-in user (not used yet: the
   * signed-in token is enough on a paired till).
   */
  async function pair(code: string): Promise<void> {
    const deviceId = useSessionStore.getState().deviceId ?? (await deviceIdNow());
    if (!deviceId) throw new ApiError('DEVICE_NOT_REGISTERED', 'Choose this device first', 400);
    const res = await online.sync.pair({ deviceId, code: code.trim() });
    await store.setMeta('deviceKey', { deviceId: res.deviceId, key: res.deviceKey });
    await store.setMeta('paired', true);
    await checkReady();
    await syncNow({ snapshot: true });
  }

  /**
   * OFFLINE-15: tell the server how the till is. At most one every 20 s (the server takes 4 a
   * minute), and also after a failed upload or pull, so the server still sees the till.
   */
  async function heartbeat(deviceId: string, force = false) {
    if (!deviceId) return;
    // Kept in localStorage, per device: a reload or a second tab is the same till to the
    // server's 4-a-minute limit (429s in the offline E2E after reloads, 2026-12-09).
    const pace = heartbeatPace(deviceId);
    const now = Date.now();
    const due = Math.max(
      pace.notBefore,
      force ? 0 : Math.max(lastHeartbeatAt, pace.at) + HEARTBEAT_GAP_MS,
    );
    if (now < due) {
      // Not dropped: what just changed (an upload, a refusal) goes out when the gap ends, so
      // the Offline sync page doesn't show a stale "last upload" (FRONTEND_TICKET_OFFLINE_15).
      if (heartbeatLater === null)
        heartbeatLater = setTimeout(() => {
          heartbeatLater = null;
          void heartbeat(deviceId).catch(() => undefined);
        }, due - now);
      return;
    }
    lastHeartbeatAt = now;
    setHeartbeatPace(deviceId, { at: now, notBefore: 0 });
    const ready = await checkReady();
    const sync = ui.getState().sync;
    const deviceKey = await deviceKeyFor(deviceId);
    // No session and no key: the server can't tell who this is, and a 401 would sign out again.
    if (!deviceKey && !useSessionStore.getState().accessToken) return;
    const answer = await online.sync
      .heartbeat(
        {
          deviceId,
          pendingRecords: sync.pending,
          rejectedRecords: sync.rejected,
          oldestPendingAt: sync.oldestPendingAt,
          lastUploadAt: sync.lastPushAt,
          appVersion,
          catalogVersion: (await store.getMeta<string>('catalogVersion')) ?? null,
          offlineReady: isReady(ready),
          readyChecks: { ...ready },
          staffWithoutPinCheck: (await staffWithoutPin()).length,
        },
        deviceKey ? { deviceKey } : undefined,
      )
      .catch((error: unknown) => {
        const wait = isApiError(error) ? retryAfterSeconds(error) : undefined;
        if (wait) setHeartbeatPace(deviceId, { at: now, notBefore: Date.now() + wait * 1000 });
        return undefined;
      });
    if (answer) await followHeartbeat(answer);
  }

  /**
   * OFFLINE-11: the server's shift for this till, when nothing about the shift waits to upload
   * (then the till's own copy is newer). A shift opened online after the copy was taken would
   * otherwise be unknown offline.
   */
  async function refreshShift() {
    if (await shiftRecordsWaiting()) return;
    const shift = await online.staff.cashShifts.current().catch(() => undefined);
    if (shift !== undefined && !(await shiftRecordsWaiting())) {
      await store.setWhole('currentShift', (shift as CashShift | null) ?? null);
    }
  }

  /** Upload, then bring the copy up to date, then say how the till is. One at a time. */
  function syncNow(opts: { snapshot?: boolean } = {}): Promise<void> {
    if (running) return running;
    // Checked before `running` is set: a sync skipped while offline must not leave it set, or
    // every later sync would wait on it and nothing would upload until a reload.
    const { enabled, draining } = ui.getState();
    if ((!enabled && !draining) || isOffline()) return Promise.resolve();
    running = (async () => {
      ui.getState().setSync({ syncing: true, lastError: null });
      let deviceId = '';
      try {
        const done = await withLock(async () => {
          deviceId = await deviceIdNow();
          const deviceKey = await deviceKeyFor(deviceId);
          const signedIn = !!useSessionStore.getState().accessToken;
          // Signed out with no key: nothing can reach the server until someone signs in.
          if (!signedIn && !deviceKey) return true;
          if ((await store.outbox()).length) {
            await pushOutbox(online.sync, store, { deviceId, appVersion, deviceKey });
          }
          if (draining || !signedIn) {
            // OFFLINE-13: switched off: upload and say how many wait, nothing else. The server
            // refuses the copy (403) and the day-end waits for this till's heartbeat count.
            // OFFLINE-10: the same while nobody is signed in: the copy's reads need a session.
            await refreshCounts();
            await heartbeat(deviceId || (await deviceIdNow()), true);
            if (draining) await finishDrainIfDone();
            return true;
          }
          const lastSnapshot = await store.getMeta<string>('generatedAt');
          const old =
            !lastSnapshot || Date.now() - new Date(lastSnapshot).getTime() > SNAPSHOT_EVERY_MS;
          if (opts.snapshot || old) {
            await pullSnapshot(online.sync, store, undefined, { fresh: opts.snapshot });
          } else await pullChanges(online.sync, store);
          ui.getState().setSync({ copyRetryAt: null });
          // The server only serves the copy to a paired offline till (OFFLINE-10).
          await store.setMeta('paired', true);
          await refreshShift();
          await pruneOld(store);
          await refreshCounts();
          if (!deviceId) deviceId = await deviceIdNow();
          await heartbeat(deviceId);
          return true;
        });
        // Another tab of this till is syncing: try again shortly, not in a minute.
        if (done !== true && !lockRetry) {
          lockRetry = setTimeout(() => {
            lockRetry = null;
            void syncNow();
          }, LOCK_RETRY_MS);
        }
      } catch (error) {
        if (notPaired(error)) {
          await store.setMeta('paired', false);
          await checkReady().catch(() => undefined);
        }
        // OFFLINE-12: offline selling was turned off for this till or business.
        const notAllowed =
          error instanceof ApiError && error.details?.reason === 'OFFLINE_NOT_ALLOWED';
        if (notAllowed) {
          ui.getState().setServerBlock('OFF');
          await checkReady().catch(() => undefined);
        }
        // OFFLINE-13: a switched-off till the server no longer lets upload at all (unpaired, or
        // switched off before the server kept the time): the records stay on the till, but
        // trying every minute won't change that. A person can still press Retry.
        if (draining && (notAllowed || notPaired(error)) && timer) {
          clearInterval(timer);
          timer = null;
        }
        // Per-till limits (429): the till keeps the copy it has; the panel says when the copy
        // can be taken again (FRONTEND_TICKET_OFFLINE_12). Not an error to show.
        const limited = error instanceof ApiError && error.status === 429;
        const wait = limited ? retryAfterSeconds(error) : null;
        ui.getState().setSync({
          lastError: limited ? null : error instanceof Error ? error.message : String(error),
          ...(wait ? { copyRetryAt: new Date(Date.now() + wait * 1000).toISOString() } : {}),
        });
        // X7: the server still hears from the till when the upload or the copy failed.
        await refreshCounts().catch(() => undefined);
        await heartbeat(deviceId || (await deviceIdNow())).catch(() => undefined);
      } finally {
        ui.getState().setSync({ syncing: false });
        await refreshCounts().catch(() => undefined);
        running = null;
      }
    })();
    return running;
  }

  /** Queries keep running while offline on an offline till: they are answered from the copy (B3). */
  function bindOnlineManager(enabled: boolean) {
    if (enabled) {
      onlineManager.setEventListener((setOnline) => {
        setOnline(true);
        return () => undefined;
      });
    } else {
      onlineManager.setEventListener((setOnline) => {
        const on = () => setOnline(true);
        const off = () => setOnline(false);
        window.addEventListener('online', on);
        window.addEventListener('offline', off);
        setOnline(navigator.onLine);
        return () => {
          window.removeEventListener('online', on);
          window.removeEventListener('offline', off);
        };
      });
    }
  }

  /**
   * FRONTEND_TICKET_OFFLINE_05: is the till open in another tab? The first tab holds a lock while
   * it is open; a later tab says so in its panel and takes over when the first one closes.
   */
  function watchTabs() {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (!locks) return;
    let release = () => {};
    const open = new Promise<void>((done) => (release = done));
    cleanups.push(() => release());
    const hold = async () => {
      ui.getState().setSync({ otherTab: false });
      await open;
    };
    void locks.request(TAB_LOCK, { ifAvailable: true }, async (lock) => {
      if (lock) return hold();
      ui.getState().setSync({ otherTab: true });
      void locks.request(TAB_LOCK, hold);
    });
  }

  /**
   * OFFLINE-13: nothing waits to upload any more after a switch-off: stop, and clear the copy
   * (it holds customers' names and phones) once nothing is left, refused records included.
   */
  async function finishDrainIfDone() {
    const left = await store.outbox();
    if (left.some((e) => e.status === 'pending')) return;
    if (!left.length) {
      ui.getState().setDraining(false);
      stop();
      await store.clearAll();
    } else if (timer) {
      // Only refused records are left: they stay for a person to see; no more tries by themselves.
      clearInterval(timer);
      timer = null;
    }
  }

  function start() {
    if (started || typeof window === 'undefined') return;
    started = true;
    // Queries are answered from the copy only on a till that sells offline (not while draining).
    bindOnlineManager(ui.getState().enabled);
    watchTabs();
    const onOnline = () => monitor.setBrowserOnline(true);
    const onOffline = () => monitor.setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    cleanups.push(() => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    });
    // The line may have come back between opening the app offline and this start: the
    // 'online' event went before anyone listened, and nothing uploaded for a minute or more
    // (FRONTEND_TICKET_OFFLINE_18). Take the browser's word now.
    monitor.setBrowserOnline(navigator.onLine);
    let wasOffline = isOffline();
    cleanups.push(
      monitor.subscribe((s) => {
        ui.getState().setConnection({ status: s.status, reason: s.reason, since: s.since });
        // Back online: upload what was made offline straight away.
        if (wasOffline && s.status === 'online') void syncNow();
        wasOffline = s.status === 'offline';
      }),
    );
    const s = monitor.getState();
    ui.getState().setConnection({ status: s.status, reason: s.reason, since: s.since });
    // Keep the copy on disk when space runs low (plan §5.5).
    void navigator.storage?.persist?.().catch(() => false);
    timer = setInterval(() => void syncNow(), SYNC_EVERY_MS);
    void refreshCounts();
    // FRONTEND_TICKET_OFFLINE_12: no full snapshot on every start (the server allows 12 an hour
    // per till). syncNow takes one when there is no copy or it is over 6 h old, else the changes.
    void syncNow();
  }

  function stop() {
    if (!started) return;
    started = false;
    if (timer) clearInterval(timer);
    timer = null;
    if (lockRetry) clearTimeout(lockRetry);
    lockRetry = null;
    for (const c of cleanups.splice(0)) c();
    if (heartbeatLater !== null) clearTimeout(heartbeatLater);
    heartbeatLater = null;
    bindOnlineManager(false);
  }

  /**
   * Called with every fresh /me: is this device an offline till of a business with offline
   * selling on? A copy left by another business or location is cleared (if nothing waits).
   */
  async function updateFromMe(me: MeResponse) {
    const enabled =
      !!me.tenant.offlineSelling && !!me.device?.offlineTill && isTillCode(me.device.tillCode);
    const owner = await store.getMeta<{ tenantId: string; locationId: string | null }>('owner');
    if (
      owner &&
      (owner.tenantId !== me.tenant.id || owner.locationId !== (me.currentLocation?.id ?? null)) &&
      !(await store.outbox()).length
    ) {
      await store.clearAll();
    }
    const wasDraining = ui.getState().draining;
    if (enabled !== ui.getState().enabled) ui.getState().setEnabled(enabled);
    if (enabled) {
      if (wasDraining) {
        // Switched on again while uploading: back to a full offline till.
        ui.getState().setDraining(false);
        stop();
      }
      start();
      return;
    }
    // No longer an offline till (device removed, switched off, or the shop turned offline
    // selling off). OFFLINE-13: what was made before still uploads; the server takes it from a
    // till that is still paired. The copy holds customers' names and phones, so it goes once
    // nothing waits.
    const waiting = await store.outbox();
    if (owner && waiting.length && me.device) {
      if (!wasDraining) {
        stop();
        ui.getState().setDraining(true);
      }
      start();
      if (waiting.some((e) => e.status === 'pending')) void syncNow();
      return;
    }
    if (wasDraining) ui.getState().setDraining(false);
    stop();
    if (owner && !waiting.length) await store.clearAll();
  }

  // Opened offline on an offline till: queries must run (from the copy) before /me answers (B1).
  if (ui.getState().enabled && typeof window !== 'undefined') bindOnlineManager(true);

  return {
    api,
    store,
    till,
    monitor,
    start,
    stop,
    syncNow,
    pair,
    updateFromMe,
    checkReady,
    refreshCounts,
    /** Records the server refused after every try, for the sync panel (FRONTEND_TICKET_OFFLINE_05). */
    async refused(): Promise<RefusedRecord[]> {
      return (await store.outbox())
        .filter((e) => e.status === 'rejected')
        .sort((a, b) => a.seq - b.seq)
        .map((e) => ({
          id: e.id,
          kind: e.kind,
          label: recordLabel(e.record),
          createdAt: e.record.createdAt,
          error: e.lastError ?? null,
          message: e.result?.result === 'REJECTED' ? (e.result.error.message ?? null) : null,
          final: isFinalRefusal(e.result),
        }));
    },
    /** Send refused records again with a fresh set of tries (all of them without ids). */
    async retry(ids?: string[]) {
      const n = await retryRejected(store, ids);
      await refreshCounts();
      if (n && !isOffline()) void syncNow();
      return n;
    },
    /** Feed for the api client's `onRequestDone`. */
    report: (info: RequestDoneInfo) => {
      if (info.path.endsWith('/health')) return;
      monitor.report(info);
    },
    setManualOffline(manual: boolean) {
      ui.getState().setManual(manual);
      monitor.setManualOffline(manual);
    },
    staffWithoutPin,
    /**
     * OFFLINE-14: an employee enters their PIN once (online), so this till can check it offline.
     * The server writes the check before answering; the next sync brings it into the copy.
     */
    async makePinReady(employeeId: string, pin: string) {
      const res = await online.identity.makeOfflinePinReady({ employeeId, pin });
      await syncNow().catch(() => undefined);
      return res;
    },
    /** D18: someone switches in at the till with their PIN. */
    async switchEmployee(pin: string) {
      const e = await till.switchEmployee(pin);
      ui.getState().setActiveEmployee(e);
      return e;
    },
    async clearEmployee() {
      await store.setMeta('activeEmployee', null);
      ui.getState().setActiveEmployee(null);
    },
  };
}

export type OfflineRuntime = ReturnType<typeof createOfflineRuntime>;

export interface RefusedRecord {
  id: string;
  kind: OutboxKind;
  /** The receipt / return / payment number when it has one. */
  label: string | null;
  createdAt: string;
  error: string | null;
  message: string | null;
  /** The server will never take it; sending it again can't help (OFFLINE-13, 17, 18). */
  final: boolean;
}

/**
 * Refusals no person can fix by sending again: made after offline selling was switched off
 * (OFFLINE-13), a bad record (OFFLINE-17 U4), or a reference to a server record that no longer
 * exists (OFFLINE-18, `retry: false`). Others (a product switched off…) a manager may fix.
 */
export const FINAL_REFUSALS = [
  'OFFLINE_NOT_ALLOWED',
  'INVALID_DATA',
  'CUSTOMER_NOT_FOUND',
  'ORDER_NOT_FOUND',
  'SHIFT_NOT_FOUND',
] as const;

function isFinalRefusal(result: UploadResult | undefined): boolean {
  return (
    result?.result === 'REJECTED' &&
    result.error.retry === false &&
    (FINAL_REFUSALS as readonly string[]).includes(result.error.code)
  );
}

function recordLabel(record: UploadRecord): string | null {
  switch (record.kind) {
    case 'order':
      return record.data.order.number;
    case 'return':
    case 'customerPayment':
      return record.data.number;
    case 'customer':
      return record.data.customer.name;
    default:
      return null;
  }
}
export { NOT_READY };

/**
 * Is this build older than the server's minimum? Compares the numbers in each (a build id is an
 * ISO time, a minimum looks like 2026.12.08-1). A dev build is never too old.
 */
export function olderThan(build: string, minimum: string): boolean {
  let a = build.match(/\d+/g)?.map(Number) ?? [];
  let b = minimum.match(/\d+/g)?.map(Number) ?? [];
  if (!a.length || !b.length) return false;
  // A build id is a time (2026-12-08T00:30…), a minimum a release (2026.12.08-1): the `-1` is a
  // release count, not an hour, so across the two forms only the dates compare (code review #11).
  if (/T\d/.test(build) !== /T\d/.test(minimum)) {
    a = a.slice(0, 3);
    b = b.slice(0, 3);
  }
  for (let i = 0; i < b.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

/** The server refuses the copy because this device isn't (or no longer is) a paired till. */
function notPaired(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const reason = error.details?.reason;
  return (
    reason === 'DEVICE_NOT_PAIRED' || reason === 'DEVICE_KEY_INVALID' || reason === 'DEVICE_REVOKED'
  );
}
