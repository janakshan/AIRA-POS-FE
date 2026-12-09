import { isApiError, isUnreachable } from '@rbp/api-client';
import { Button, EmptyState, ErrorState } from '@rbp/ui';
import { WifiOffIcon } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useOfflineStore } from '@/features/offline/offline-store';
import { useErrorMessage } from './use-error-message';

/**
 * A failure inside the app rather than an answer from the server: show what it was (developer
 * text, untranslated) so a photo of the screen is enough to find it (A-406).
 */
const appErrorText = (error: unknown): string | undefined => {
  if (error instanceof Error) return `${error.name}: ${error.message}`.slice(0, 160);
  return error == null ? undefined : String(error).slice(0, 160);
};

const clock = () =>
  new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

export function QueryError({
  error,
  onRetry,
  className,
}: {
  error: unknown;
  onRetry?: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const message = useErrorMessage();
  // FRONTEND_TICKET_OFFLINE_06: an offline till without its connection. Screens the till can't
  // serve from its copy (back office) say so plainly instead of "Something went wrong".
  const tillOffline = useOfflineStore((s) => s.enabled && s.connection.status === 'offline');
  const needsConnection =
    tillOffline &&
    (isUnreachable(error) || (isApiError(error) && error.code === 'NEEDS_CONNECTION'));
  const code = isApiError(error)
    ? [error.code, error.ref && t('errors.reference', { ref: error.ref, time: clock() })]
        .filter(Boolean)
        .join(' · ')
    : appErrorText(error);
  useEffect(() => {
    if (!isApiError(error)) console.error('[QueryError]', error);
  }, [error]);
  if (needsConnection) {
    return (
      <EmptyState
        icon={WifiOffIcon}
        className={className}
        title={t('offline.needsConnection.title')}
        description={t('offline.needsConnection.body')}
        action={
          onRetry ? (
            <Button variant="outline" onClick={onRetry}>
              {t('actions.retry')}
            </Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <ErrorState
      className={className}
      title={t('states.errorTitle')}
      description={message(error, { withRef: false })}
      code={code}
      onRetry={onRetry}
      retryLabel={t('actions.retry')}
    />
  );
}
