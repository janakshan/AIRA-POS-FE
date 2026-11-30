import { describe, expect, it } from 'vitest';
import { formatPhone, normalizePhone, plainPhone, unspacedDigits } from './phone';

describe('normalizePhone', () => {
  it.each([
    '0771234567',
    '077 123 4567',
    '077-123-4567',
    '771234567',
    '+94 77 123 4567',
    '94771234567',
    '0094771234567',
  ])('normalizes %s to E.164', (input) => {
    expect(normalizePhone(input)).toBe('+94771234567');
  });

  it('keeps other countries when given with +', () => {
    expect(normalizePhone('+44 20 7946 0958')).toBe('+442079460958');
  });

  it.each(['', '12345', '077123456', '+94 77 123 45678', 'abc'])('rejects %s', (input) => {
    expect(normalizePhone(input)).toBeNull();
  });
});

describe('formatPhone', () => {
  it('shows Sri Lankan numbers in local form', () => {
    expect(formatPhone('+94771234567')).toBe('077 123 4567');
    expect(formatPhone('+442079460958')).toBe('+442079460958');
  });
});

describe('phone order labels (A-386)', () => {
  it('shows a Sri Lankan number as typed, without spaces', () => {
    expect(plainPhone('+94777593402')).toBe('0777593402');
    expect(plainPhone('+447700900123')).toBe('+447700900123');
  });

  it('drops the spaces older labels were saved with, keeping the name apart', () => {
    expect(unspacedDigits('077 400 0101')).toBe('0774000101');
    expect(unspacedDigits('222 2')).toBe('2222');
    expect(unspacedDigits('077 123 4567 · Ravi')).toBe('0771234567 · Ravi');
    expect(unspacedDigits('Hold 2')).toBe('Hold 2');
  });
});
