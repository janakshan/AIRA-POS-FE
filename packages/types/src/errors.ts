/** Stable business error codes shared by the mock API and the future NestJS API. */
export const ERROR_CODES = [
  'UNAUTHENTICATED',
  'INVALID_CREDENTIALS',
  'FORBIDDEN',
  'FEATURE_NOT_ENABLED',
  'LOCATION_NOT_ALLOWED',
  'TENANT_NOT_FOUND',
  'NOT_FOUND',
  'VALIDATION_FAILED',
  'INVALID_PIN',
  'EMPLOYEE_LOCKED',
  'VERIFICATION_REQUIRED',
  'EMPLOYEE_NOT_AUTHORIZED',
  /** The PIN is valid but that employee isn't assigned to this location (HR-003 clock in). */
  'EMPLOYEE_WRONG_LOCATION',
  'CONFLICT',
  /** 429: too many requests from this network; `details.retryAfterSeconds`. */
  'RATE_LIMITED',
  /** 429: sign-in locked after failed attempts; `details.retryAfterSeconds`. */
  'TOO_MANY_ATTEMPTS',
  /** 403: this till's X-Device-Id isn't an active device of the business. */
  'DEVICE_NOT_REGISTERED',
  /** The connected server doesn't offer this yet (real API mode). */
  'NOT_SUPPORTED',
  'NETWORK_ERROR',
  /** No response in time (client-side timeout); the request may or may not have reached the server. */
  'TIMEOUT',
  /**
   * 503: the server gave up within its own time limit (a lock, a slow query) and saved nothing;
   * `details.reason` STATEMENT_TIMEOUT / TRANSACTION_TIMEOUT / DB_POOL_TIMEOUT / LOCK_TIMEOUT.
   * The client sends it once more after `Retry-After`.
   */
  'SERVER_BUSY',
  'INTERNAL_ERROR',
  /** Offline till: this action needs the internet (it isn't done offline). */
  'NEEDS_CONNECTION',
  /** 403: offline selling is off for the business, or this device isn't an offline till. */
  'OFFLINE_NOT_ALLOWED',
  /** 410: the till's copy is too old for the changes feed; take a new snapshot. */
  'RESNAPSHOT',
  /** 409: a record with this id exists with other content. */
  'ID_CONFLICT',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    requestId?: string;
    /** Short code the user can read out to support (last 8 of the request id). */
    ref?: string;
    details?: Record<string, unknown>;
  };
}
