import { Button, Tooltip, TooltipContent, TooltipTrigger, toast } from '@rbp/ui';
import { cn } from '@rbp/utils';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { RefreshCwIcon } from 'lucide-react';
import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

/** Keep the icon spinning at least this long so a fast refresh still reads as "it ran". */
const MIN_SPIN_MS = 500;

function useIsOnline() {
  return useSyncExternalStore(
    (cb) => onlineManager.subscribe(cb),
    () => onlineManager.isOnline(),
    () => true,
  );
}

/**
 * Refetch every query the open screen is using. The app runs installed (standalone PWA), so there
 * is no browser reload button; this is the one-tap "get me fresh data". Local state (the cart,
 * unsaved forms) is untouched. `refreshing` only tracks refreshes started here, not background
 * polling, so the spinner doesn't run forever on screens with a refetchInterval.
 */
function useRefreshData() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const [refreshing, setRefreshing] = useState(false);
  const running = useRef(false);

  const refresh = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setRefreshing(true);
    const started = Date.now();
    try {
      await queryClient.refetchQueries({ type: 'active' }, { throwOnError: true });
    } catch {
      toast.error(t('shell.refreshFailed'));
    } finally {
      const left = MIN_SPIN_MS - (Date.now() - started);
      if (left > 0) await new Promise((r) => setTimeout(r, left));
      running.current = false;
      setRefreshing(false);
    }
  }, [queryClient, t]);

  return { refresh, refreshing };
}

export function RefreshButton({
  variant = 'default',
  className,
}: {
  /** `dark`: the classic black header (outlined like its Sign out button). */
  variant?: 'default' | 'dark';
  className?: string;
}) {
  const { t } = useTranslation();
  const { refresh, refreshing } = useRefreshData();
  const online = useIsOnline();
  const label = refreshing ? t('shell.refreshing') : t('shell.refresh');
  const icon = <RefreshCwIcon className={cn(refreshing && 'animate-spin')} aria-hidden />;

  const button =
    variant === 'dark' ? (
      <button
        type="button"
        className={cn(
          'flex size-11 items-center justify-center rounded-md border border-white/30 focus-ring hover:bg-white/10 active:brightness-90 disabled:opacity-50 [&_svg]:size-5',
          className,
        )}
        onClick={() => void refresh()}
        disabled={refreshing || !online}
        aria-label={label}
        aria-busy={refreshing}
      >
        {icon}
      </button>
    ) : (
      <Button
        variant="ghost"
        size="icon"
        className={className}
        onClick={() => void refresh()}
        disabled={refreshing || !online}
        aria-label={label}
        aria-busy={refreshing}
      >
        {icon}
      </Button>
    );

  return (
    <Tooltip>
      {/* span: a disabled button fires no pointer events, so the tooltip needs a wrapper. */}
      <TooltipTrigger asChild>
        <span className="inline-flex">{button}</span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
