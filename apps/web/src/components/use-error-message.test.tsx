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

  it('words the 2026-12-03 server answers (FRONTEND_GUIDE_2026-12-03)', () => {
    expect(
      message(
        new ApiError('CONFLICT', 'This bill only has Rs 225.00 left to pay.', 409, {
          details: {
            reason: 'PAYMENT_EXCEEDS_DUE',
            amountDue: 22500,
            amountPaid: 22500,
            total: 45000,
          },
        }),
      ),
    ).toMatch(/^This bill only has (Rs|LKR)\.?\s?225\.00 left to pay\./);
    // Paid on another till (FRONTEND_TICKET_PAID_ELSEWHERE): the amount, and that nothing was taken here.
    expect(
      message(
        new ApiError('CONFLICT', 'This bill is already paid.', 409, {
          details: { reason: 'ALREADY_PAID', amountPaid: 82500, method: 'CASH' },
        }),
      ),
    ).toMatch(/^This bill is already paid \((Rs|LKR)\.?\s?825\.00\)\. Nothing more was taken/);
    expect(
      message(
        new ApiError('CONFLICT', 'Not enough stock: Milk Packet (3 left)', 409, {
          details: {
            reason: 'INSUFFICIENT_STOCK',
            productId: 'prd_1',
            name: 'Milk Packet',
            requested: 4,
            onHand: 3,
          },
        }),
      ),
    ).toBe('Not enough stock: Milk Packet (3 left)');
    expect(
      message(
        new ApiError('VALIDATION_FAILED', 'Cash out is more than the cash in the drawer', 400, {
          details: { reason: 'CASH_OUT_EXCEEDS_DRAWER', expectedCash: 150000 },
        }),
      ),
    ).toMatch(/^Only (Rs|LKR)\.?\s?1,500\.00 in the drawer\.$/);
    expect(
      message(
        new ApiError('SERVER_BUSY', 'The server took too long to answer.', 503, {
          ref: 'K6KMGDCM',
          details: { reason: 'STATEMENT_TIMEOUT' },
        }),
      ),
    ).toMatch(
      /^The server is busy and nothing was saved\. Try again\. \(Ref K6KMGDCM · \d\d:\d\d\)$/,
    );
    expect(
      message(
        new ApiError('CONFLICT', 'This request was already saved.', 409, {
          details: { reason: 'IDEMPOTENCY_ALREADY_SAVED' },
        }),
      ),
    ).toBe('This was already saved. Refresh to see it before trying again.');
  });

  it('words the open-item take-back refusal (BACKEND_TICKET_OFFLINE_05)', () => {
    expect(
      message(
        new ApiError('CONFLICT', 'Cake was typed in at the till', 409, {
          details: { reason: 'OPEN_ITEM_DISPOSITION', disposition: 'RESALE' },
        }),
      ),
    ).toBe(
      'This item was typed in at the till, so it can only be marked “Not prepared yet” or “Wastage”.',
    );
  });
});
