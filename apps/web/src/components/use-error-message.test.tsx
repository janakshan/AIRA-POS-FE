import { ApiError } from '@rbp/api-client';
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '@/app/i18n';
import { useErrorMessage } from './use-error-message';

const message = (error: unknown) => renderHook(() => useErrorMessage()).result.current(error);

describe('useErrorMessage', () => {
  it('words the server’s void refusals (BACKEND_TICKET_VOID)', () => {
    expect(
      message(
        new ApiError('CONFLICT', 'Return the remaining items instead of voiding', 409, {
          details: { reason: 'ORDER_HAS_RETURNS', returns: 1 },
        }),
      ),
    ).toBe(
      "Can't void this bill: an item on it was already returned. To give back the rest, use Return.",
    );
    expect(
      message(
        new ApiError('CONFLICT', 'Orders can only be voided on the same day', 409, {
          details: { reason: 'VOID_WINDOW_EXPIRED' },
        }),
      ),
    ).toBe(
      "Can't void this bill: only today's bills can be voided. To take items back, use Return.",
    );
  });
});
