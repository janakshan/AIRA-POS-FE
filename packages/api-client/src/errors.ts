import type { ApiErrorBody, ErrorCode } from '@rbp/types';

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly requestId: string | undefined;
  /** Short code the user can read out to support (server's `ref`, else from the request id). */
  readonly ref: string | undefined;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    status: number,
    extra: { requestId?: string; ref?: string; details?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.requestId = extra.requestId;
    this.ref = extra.ref ?? (extra.requestId ? errorRef(extra.requestId) : undefined);
    this.details = extra.details;
  }
}

/** The server's support code for a request id: its last 8 letters/digits, upper-case. */
export const errorRef = (requestId: string) =>
  requestId
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(-8)
    .toUpperCase();

/** Seconds the server asked to wait (429), if it said. */
export function retryAfterSeconds(error: ApiError): number | undefined {
  const s = error.details?.retryAfterSeconds;
  return typeof s === 'number' && s > 0 ? Math.ceil(s) : undefined;
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    'error' in value &&
    typeof (value as ApiErrorBody).error?.code === 'string'
  );
}
