import { ERROR_CODES, type ErrorCode } from '@rbp/types';
import type { ApiClient, HttpMethod, RequestOptions } from '../client';
import { ApiError } from '../errors';

const KNOWN = new Set<string>(ERROR_CODES);

const BY_STATUS: Record<number, ErrorCode> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMITED',
};

/**
 * Nest's own exceptions arrive as `HTTP_ERROR` (BE-GAP B12). Give them the contract's code for
 * their status so the UI's error messages and 404 handling keep working.
 */
export function normalizeError(error: unknown): unknown {
  if (!(error instanceof ApiError) || KNOWN.has(error.code)) return error;
  const code = BY_STATUS[error.status] ?? 'INTERNAL_ERROR';
  return new ApiError(code, error.message, error.status, {
    ...(error.requestId ? { requestId: error.requestId } : {}),
    ...(error.ref ? { ref: error.ref } : {}),
    ...(error.details ? { details: error.details } : {}),
  });
}

export function withNormalizedErrors(client: ApiClient): ApiClient {
  const request = <T>(method: HttpMethod, path: string, options?: RequestOptions) =>
    client.request<T>(method, path, options).catch((error: unknown) => {
      throw normalizeError(error);
    });
  return {
    request,
    get: (path, opts) => request('GET', path, opts),
    post: (path, body, opts) => request('POST', path, { ...opts, body }),
    patch: (path, body, opts) => request('PATCH', path, { ...opts, body }),
    put: (path, body, opts) => request('PUT', path, { ...opts, body }),
    delete: (path, opts) => request('DELETE', path, opts),
  };
}
