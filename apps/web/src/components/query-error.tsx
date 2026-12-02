import { isApiError } from '@rbp/api-client';
import { ErrorState } from '@rbp/ui';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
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
  const code = isApiError(error)
    ? [error.code, error.ref && t('errors.reference', { ref: error.ref, time: clock() })]
        .filter(Boolean)
        .join(' · ')
    : appErrorText(error);
  useEffect(() => {
    if (!isApiError(error)) console.error('[QueryError]', error);
  }, [error]);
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
