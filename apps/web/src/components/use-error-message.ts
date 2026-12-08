import { type ApiError, isApiError, retryAfterSeconds } from '@rbp/api-client';
import { formatMoney } from '@rbp/utils';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';

/**
 * Errors the user can't fix themselves, so support needs to find them: these carry the server's
 * reference and the time (BE error journal, `GET /admin/errors?q=<ref>`).
 */
const needsSupport = (error: ApiError) =>
  error.status >= 500 ||
  error.code === 'SERVER_BUSY' ||
  error.code === 'INTERNAL_ERROR' ||
  error.code === 'DEVICE_NOT_REGISTERED' ||
  error.code === 'NOT_SUPPORTED';

/**
 * The products short, with what is left of each: `details.items` of a 409 OUT_OF_STOCK, or the
 * one product of a 409 INSUFFICIENT_STOCK (stock adjustment, wastage, transfer).
 */
function outOfStockItems(error: ApiError): { name: string; onHand: number }[] {
  const items =
    error.details?.reason === 'INSUFFICIENT_STOCK' ? [error.details] : error.details?.items;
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

/** Amounts (minor units) in a business rule's details, shown as money in its message. */
const MONEY_DETAILS: Record<string, string[]> = {
  // Rupees, like the till's money inputs: this hook also runs outside the signed-in app.
  PAYMENT_EXCEEDS_DUE: ['amountDue', 'amountPaid', 'total'],
  ALREADY_PAID: ['amountPaid'],
  CASH_OUT_EXCEEDS_DRAWER: ['expectedCash'],
};

/** Map an error to a localised, user-facing message using stable error codes. */
export function useErrorMessage() {
  const { t, i18n } = useTranslation();
  const locale = localeFor(i18n.language);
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
        if (reason === 'OUT_OF_STOCK' || reason === 'INSUFFICIENT_STOCK') {
          // A-405: "Not enough stock: Milk Packet (3 left), …" — only when the server lists them.
          const onHand = error.details?.onHand;
          if (short.length)
            message = t(`errorReasons.${reason}`, {
              items: short
                .map((i) => `${i.name} (${t('pos.left', { count: Math.max(0, i.onHand) })})`)
                .join(', '),
            });
          else if (reason === 'INSUFFICIENT_STOCK' && typeof onHand === 'number')
            message = t('errorReasons.INSUFFICIENT_STOCK_count', { onHand: Math.max(0, onHand) });
        } else if (typeof reason === 'string' && error.code !== 'DEVICE_NOT_REGISTERED') {
          const values: Record<string, unknown> = { ...error.details };
          for (const field of MONEY_DETAILS[reason] ?? []) {
            const amount = values[field];
            if (typeof amount === 'number')
              values[field] = formatMoney({ amount, currency: 'LKR' }, locale);
          }
          if (reason === 'PAYMENT_EXCEEDS_DUE') values.due = values.amountDue;
          message = t(`errorReasons.${reason}`, { defaultValue: message, ...values });
        }
        return withRef && error.ref && needsSupport(error)
          ? `${message} ${t('errors.reference', { ref: error.ref, time: clock() })}`
          : message;
      }
      return t('errors.INTERNAL_ERROR');
    },
    [t, locale],
  );
}
