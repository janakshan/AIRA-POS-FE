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
    ).toBe('This sale has returns — return the remaining items instead of voiding.');
    expect(
      message(
        new ApiError('CONFLICT', 'Orders can only be voided on the same day', 409, {
          details: { reason: 'VOID_WINDOW_EXPIRED' },
        }),
      ),
    ).toBe("Only today's sales can be voided. Use Return for older sales.");
  });
});
