import { type ApiError, isApiError, retryAfterSeconds } from '@rbp/api-client';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Errors the user can't fix themselves, so support needs to find them: these carry the server's
 * reference and the time (BE error journal, `GET /admin/errors?q=<ref>`).
 */
const needsSupport = (error: ApiError) =>
  error.status >= 500 ||
  error.code === 'INTERNAL_ERROR' ||
  error.code === 'DEVICE_NOT_REGISTERED' ||
  error.code === 'NOT_SUPPORTED';

/** `details.items` of a 409 OUT_OF_STOCK: the products short, with what is left of each. */
function outOfStockItems(error: ApiError): { name: string; onHand: number }[] {
  const items = error.details?.items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((i: unknown) => {
    const row = i as { name?: unknown; onHand?: unknown };
    return typeof row.name === 'string' && typeof row.onHand === 'number'
      ? [{ name: row.name, onHand: row.onHand }]
      : [];
  });
}

const clock = () =>
  new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

/** Map an error to a localised, user-facing message using stable error codes. */
export function useErrorMessage() {
  const { t } = useTranslation();
  return useCallback(
    /** `withRef: false` when the reference is shown elsewhere (QueryError). */
    (error: unknown, { withRef = true }: { withRef?: boolean } = {}): string => {
      if (isApiError(error)) {
        const wait = retryAfterSeconds(error);
        let message =
          wait && (error.code === 'RATE_LIMITED' || error.code === 'TOO_MANY_ATTEMPTS')
            ? t(`errors.${error.code}_wait`, { minutes: Math.max(1, Math.ceil(wait / 60)) })
            : t(`errors.${error.code}`, { defaultValue: error.message });
        // A business rule's own wording (e.g. LAST_ADMIN) when there is one.
        const reason = error.details?.reason;
        const short = outOfStockItems(error);
        if (reason === 'OUT_OF_STOCK') {
          // A-405: "Not enough stock: Milk Packet (3 left), …" — only when the server lists them.
          if (short.length)
            message = t('errorReasons.OUT_OF_STOCK', {
              items: short
                .map((i) => `${i.name} (${t('pos.left', { count: Math.max(0, i.onHand) })})`)
                .join(', '),
            });
        } else if (typeof reason === 'string' && error.code !== 'DEVICE_NOT_REGISTERED')
          message = t(`errorReasons.${reason}`, { defaultValue: message, ...error.details });
        return withRef && error.ref && needsSupport(error)
          ? `${message} ${t('errors.reference', { ref: error.ref, time: clock() })}`
          : message;
      }
      return t('errors.INTERNAL_ERROR');
    },
    [t],
  );
}
