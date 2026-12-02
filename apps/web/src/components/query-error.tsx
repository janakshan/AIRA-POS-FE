import { isApiError } from '@rbp/api-client';
import { ErrorState } from '@rbp/ui';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from './use-error-message';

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
    : undefined;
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
