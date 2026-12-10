import type { OfflineEmployee } from '@rbp/types';
import { Badge, Button, Input, PinKeypad, ResponsiveDialog, Switch, toast } from '@rbp/ui';
import { cn, formatElapsed } from '@rbp/utils';
import {
  CheckCircle2Icon,
  CircleAlertIcon,
  CloudOffIcon,
  CloudUploadIcon,
  RefreshCwIcon,
  UserRoundIcon,
  WifiIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/components/use-error-message';
import { offline } from '@/lib/api';
import {
  ADVICE_CHECKS,
  isReady,
  OUTBOX_WARN_AT,
  type ReadyChecks,
  useNoOfflineCopy,
  useOfflineStore,
  useOutboxFull,
  useStaleUploads,
} from '../offline-store';
import type { RefusedRecord } from '../runtime';

/**
 * Offline selling on the till (plan §5.5, §11): a header button that says whether the till is
 * online or working offline and how many things wait to upload, and opens the sync panel.
 * Only on offline tills.
 */
export function OfflineStatusButton({ variant = 'default' }: { variant?: 'default' | 'dark' }) {
  const { t } = useTranslation();
  // OFFLINE-13: still shown after a switch-off while records upload, so the cashier sees them go.
  const enabled = useOfflineStore((s) => s.enabled || s.draining);
  const status = useOfflineStore((s) => s.connection.status);
  const pending = useOfflineStore((s) => s.sync.pending);
  const rejected = useOfflineStore((s) => s.sync.rejected);
  const syncing = useOfflineStore((s) => s.sync.syncing);
  const stale = useStaleUploads();
  const full = useOutboxFull();
  const [open, setOpen] = useState(false);
  if (!enabled) return null;
  const isOffline = status === 'offline';
  return (
    <>
      <Button
        variant={isOffline ? 'destructive' : 'outline'}
        size="sm"
        onClick={() => setOpen(true)}
        aria-label={t('offline.status.open')}
        className={cn(
          'gap-1.5',
          variant === 'dark' && !isOffline && 'border-white/30 bg-transparent text-white',
        )}
      >
        {isOffline ? (
          <CloudOffIcon aria-hidden />
        ) : syncing ? (
          <RefreshCwIcon aria-hidden className="animate-spin" />
        ) : (
          <WifiIcon aria-hidden />
        )}
        <span className="max-sm:sr-only">
          {isOffline ? t('offline.status.offline') : t('offline.status.online')}
        </span>
        {pending + rejected > 0 && (
          <Badge
            variant={rejected || stale || full ? 'destructive' : 'secondary'}
            className="tabular"
          >
            {pending + rejected}
          </Badge>
        )}
      </Button>
      {open && <SyncDialog open={open} onOpenChange={setOpen} />}
    </>
  );
}

const READY_KEYS: (keyof ReadyChecks)[] = [
  'paired',
  'allowed',
  'appVersion',
  'fresh',
  'tillCode',
  'pins',
  'persisted',
  'installed',
];

/** OFFLINE-10 "Pair this till": the 6-digit code from Settings → Devices (valid 10 minutes). */
function PairTillForm() {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = /^\d{6}$/.test(code);
  return (
    <form
      className="mt-1 flex items-center gap-2 ps-6"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid) return;
        setBusy(true);
        try {
          await offline.pair(code);
          toast.success(t('offline.pair.done'));
          setCode('');
        } catch (error) {
          toast.error(errorMessage(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Input
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
        inputMode="numeric"
        autoComplete="one-time-code"
        placeholder="000000"
        aria-label={t('offline.pair.code')}
        className="w-32 font-mono tracking-widest tabular-nums"
      />
      <Button type="submit" size="sm" disabled={!valid} loading={busy}>
        {t('offline.pair.submit')}
      </Button>
    </form>
  );
}

function SyncDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const connection = useOfflineStore((s) => s.connection);
  const manual = useOfflineStore((s) => s.manual);
  const sync = useOfflineStore((s) => s.sync);
  const ready = useOfflineStore((s) => s.ready);
  const active = useOfflineStore((s) => s.activeEmployee);
  const draining = useOfflineStore((s) => s.draining);
  const [pin, setPin] = useState('');
  const [switching, setSwitching] = useState(false);
  const [busy, setBusy] = useState(false);
  const stale = useStaleUploads();
  const full = useOutboxFull();
  const isOffline = connection.status === 'offline';

  const switchIn = async (value: string) => {
    setBusy(true);
    try {
      const e = await offline.switchEmployee(value);
      toast.success(t('offline.staff.switched', { name: e.fullName }));
      setSwitching(false);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPin('');
      setBusy(false);
    }
  };

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('offline.dialog.title')}
      description={t('offline.dialog.description')}
      closeLabel={t('actions.close')}
      footer={
        <Button
          onClick={() => {
            void offline.checkReady();
            void offline.syncNow();
          }}
          disabled={isOffline || sync.syncing}
        >
          <RefreshCwIcon aria-hidden className={cn(sync.syncing && 'animate-spin')} />
          {t('offline.dialog.syncNow')}
        </Button>
      }
    >
      <div className="space-y-5 px-6 pb-4">
        <section className="flex items-start justify-between gap-4 rounded-lg border p-3">
          <div>
            <p className="flex items-center gap-2 font-semibold">
              {isOffline ? (
                <CloudOffIcon aria-hidden className="size-4" />
              ) : (
                <WifiIcon aria-hidden className="size-4" />
              )}
              {isOffline
                ? t(`offline.reason.${connection.reason ?? 'unreachable'}`)
                : t('offline.status.onlineLong')}
            </p>
            <p className="text-sm text-muted-foreground">
              {t('offline.dialog.since', {
                time: formatElapsed(new Date(connection.since).toISOString()),
              })}
            </p>
          </div>
          <label className="flex items-center gap-2 text-sm font-medium">
            <Switch checked={manual} onCheckedChange={(v) => offline.setManualOffline(v)} />
            {t('offline.dialog.workOffline')}
          </label>
        </section>

        {sync.otherTab && (
          <p role="status" className="rounded-md border border-warning bg-warning/10 p-2 text-sm">
            {t('offline.dialog.otherTab')}
          </p>
        )}
        <section aria-labelledby="offline-uploads" className="space-y-1">
          <h3 id="offline-uploads" className="flex items-center gap-2 font-semibold">
            <CloudUploadIcon aria-hidden className="size-4" />
            {t('offline.dialog.uploads')}
          </h3>
          <p className="text-sm">
            {sync.pending
              ? t('offline.dialog.pending', { count: sync.pending })
              : t('offline.dialog.nothingPending')}
            {sync.oldestPendingAt &&
              ` · ${t('offline.dialog.oldest', { time: formatElapsed(sync.oldestPendingAt) })}`}
          </p>
          {stale && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {t('offline.dialog.stale')}
            </p>
          )}
          {full && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {t('offline.dialog.full', { count: OUTBOX_WARN_AT })}
            </p>
          )}
          {sync.rejected > 0 && (
            <>
              <p className="text-sm font-medium text-destructive">
                {t('offline.dialog.rejected', { count: sync.rejected })}
              </p>
              <RefusedList count={sync.rejected} />
            </>
          )}
          <p className="text-xs text-muted-foreground">
            {t('offline.dialog.lastSync', {
              pull: sync.lastPullAt ? formatElapsed(sync.lastPullAt) : '—',
              push: sync.lastPushAt ? formatElapsed(sync.lastPushAt) : '—',
            })}
          </p>
          {sync.lastError && (
            <p className="text-xs text-destructive">{t('offline.dialog.syncFailed')}</p>
          )}
          {sync.copyRetryAt && <CopyLater at={sync.copyRetryAt} />}
        </section>

        <section aria-labelledby="offline-ready" className="space-y-1">
          <h3 id="offline-ready" className="font-semibold">
            {isReady(ready) ? t('offline.ready.yes') : t('offline.ready.no')}
          </h3>
          <ul className="space-y-1 text-sm">
            {READY_KEYS.map((k) => (
              <li key={k}>
                <span className="flex items-center gap-2">
                  {ready[k] ? (
                    <CheckCircle2Icon aria-hidden className="size-4 text-success" />
                  ) : (
                    <CircleAlertIcon aria-hidden className="size-4 text-warning" />
                  )}
                  <span className={cn(!ready[k] && 'text-muted-foreground')}>
                    {t(`offline.ready.${k}`)}
                    {(ADVICE_CHECKS as readonly string[]).includes(k) &&
                      ` (${t('offline.ready.advice')})`}
                  </span>
                </span>
                {k === 'paired' && !ready.paired && !isOffline && <PairTillForm />}
              </li>
            ))}
          </ul>
        </section>

        {!isOffline && !draining && <StaffPinsSection />}

        <section aria-labelledby="offline-staff" className="space-y-2">
          <h3 id="offline-staff" className="flex items-center gap-2 font-semibold">
            <UserRoundIcon aria-hidden className="size-4" />
            {t('offline.staff.title')}
          </h3>
          <p className="text-sm">
            {active
              ? t('offline.staff.active', { name: active.fullName })
              : t('offline.staff.signedIn')}
          </p>
          {switching ? (
            <div className="mx-auto max-w-xs space-y-2">
              <p className="text-center text-sm text-muted-foreground">
                {t('offline.staff.enterPin')}
              </p>
              <PinKeypad
                value={pin}
                onChange={setPin}
                onComplete={(v) => void switchIn(v)}
                disabled={busy}
                clearLabel={t('actions.clear')}
                backspaceLabel={t('actions.backspace')}
              />
            </div>
          ) : (
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setSwitching(true)}>
                {t('offline.staff.switch')}
              </Button>
              {active && (
                <Button variant="ghost" size="sm" onClick={() => void offline.clearEmployee()}>
                  {t('offline.staff.clear')}
                </Button>
              )}
            </div>
          )}
        </section>
      </div>
    </ResponsiveDialog>
  );
}

/**
 * OFFLINE-14 "enter your PIN once": staff of this location whose PIN this till can't check while
 * offline yet. Each enters it here once (online); the next sync brings the check into the copy.
 */
function StaffPinsSection() {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const lastPullAt = useOfflineStore((s) => s.sync.lastPullAt);
  const [staff, setStaff] = useState<OfflineEmployee[]>([]);
  // Ready now, though the copy may not have their check until the next sync.
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const [entering, setEntering] = useState<OfflineEmployee | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void offline.staffWithoutPin().then((list) => live && setStaff(list));
    return () => {
      live = false;
    };
  }, [lastPullAt]);
  const waiting = staff.filter((e) => !done.has(e.id));
  if (!waiting.length) return null;

  const submit = async (employee: OfflineEmployee, value: string) => {
    setBusy(true);
    try {
      await offline.makePinReady(employee.id, value);
      setDone((d) => new Set(d).add(employee.id));
      toast.success(t('offline.pins.done', { name: employee.fullName }));
      setEntering(null);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPin('');
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="offline-pins" className="space-y-2">
      <h3 id="offline-pins" className="font-semibold">
        {t('offline.pins.title')}
      </h3>
      <p className="text-sm text-muted-foreground">{t('offline.pins.hint')}</p>
      {entering ? (
        <div className="mx-auto max-w-xs space-y-2">
          <p className="text-center text-sm font-medium">
            {t('offline.pins.enterFor', { name: entering.fullName })}
          </p>
          <PinKeypad
            value={pin}
            onChange={setPin}
            onComplete={(v) => void submit(entering, v)}
            disabled={busy}
            clearLabel={t('actions.clear')}
            backspaceLabel={t('actions.backspace')}
          />
          <Button
            variant="ghost"
            size="sm"
            className="w-full"
            onClick={() => {
              setEntering(null);
              setPin('');
            }}
          >
            {t('actions.cancel')}
          </Button>
        </div>
      ) : (
        <ul className="divide-y rounded-lg border text-sm">
          {waiting.map((e) => (
            <li key={e.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="min-w-0 truncate font-medium">{e.fullName}</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEntering(e)}
                aria-label={t('offline.pins.enterFor', { name: e.fullName })}
              >
                {t('offline.pins.enter')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * What the server refused after every try, each with "Send again" (FRONTEND_TICKET_OFFLINE_05):
 * a manager fixes the cause (a product switched back on, a customer…) and sends it again.
 */
function RefusedList({ count }: { count: number }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const [items, setItems] = useState<RefusedRecord[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void offline.refused().then((list) => live && setItems(list));
    return () => {
      live = false;
    };
  }, [count]);
  const retry = async (ids?: string[]) => {
    setBusy(true);
    try {
      const n = await offline.retry(ids);
      toast.success(t('offline.refused.retried', { count: n }));
      setItems(await offline.refused());
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  if (!items.length) return null;
  const sendable = items.filter((r) => !r.final);
  return (
    <div className="space-y-2">
      <ul className="divide-y rounded-lg border text-sm">
        {items.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <div className="min-w-0">
              <p className="font-medium">
                {t(`offline.refused.kinds.${r.kind}`)}
                {r.label && ` · ${r.label}`}
              </p>
              <p
                className={cn(
                  'text-xs text-muted-foreground',
                  // The reason of a final refusal is the whole story: show all of it.
                  !r.final && 'truncate',
                )}
              >
                {formatElapsed(r.createdAt)}
                {r.final && r.error
                  ? ` · ${t(`offline.refused.final.${r.error}`)}`
                  : r.error && ` · ${r.message ?? r.error}`}
              </p>
            </div>
            {!r.final && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void retry([r.id])}
              >
                {t('offline.refused.retry')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {sendable.length > 1 && (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void retry(sendable.map((r) => r.id))}
        >
          {t('offline.refused.retryAll')}
        </Button>
      )}
    </div>
  );
}

/**
 * The server's limit refused the copy (429): the till sells from the copy it has, and says when
 * the copy updates (FRONTEND_TICKET_OFFLINE_12). Read when the panel opens.
 */
function CopyLater({ at }: { at: string }) {
  const { t } = useTranslation();
  const [now] = useState(() => Date.now());
  const ms = new Date(at).getTime() - now;
  if (ms <= 0) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {t('offline.dialog.copyLater', { minutes: Math.max(1, Math.ceil(ms / 60_000)) })}
    </p>
  );
}

/** Across the top while the till works offline: sales go on, and are kept to upload. */
export function OfflineTillBanner() {
  const { t } = useTranslation();
  const pending = useOfflineStore((s) => s.sync.pending);
  const stale = useStaleUploads();
  const full = useOutboxFull();
  const offlineNow = useOfflineStore((s) => s.connection.status === 'offline');
  // FRONTEND_TICKET_OFFLINE_09: with no whole copy nothing can be sold offline; don't promise it.
  const noCopy = useNoOfflineCopy();
  return (
    <div
      role="status"
      className={cn(
        'flex items-center justify-center gap-2 px-4 py-2 text-center text-sm font-medium',
        noCopy
          ? 'bg-destructive text-destructive-foreground'
          : 'bg-warning text-warning-foreground',
      )}
    >
      <CloudOffIcon aria-hidden className="size-4 shrink-0" />
      {offlineNow && (noCopy ? t('offline.bannerNoCopy') : t('offline.banner', { count: pending }))}
      {stale && <strong className="ml-1">{t('offline.dialog.stale')}</strong>}
      {full && (
        <strong className="ml-1">{t('offline.dialog.full', { count: OUTBOX_WARN_AT })}</strong>
      )}
    </div>
  );
}
