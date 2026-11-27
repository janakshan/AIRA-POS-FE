import { isApiError } from '@rbp/api-client';

/** English operator-facing error text: the server's own message plus the request id. */
export function adminErrorText(error: unknown): string {
  if (!isApiError(error)) return error instanceof Error ? error.message : 'Something went wrong';
  if (error.status === 0) return 'Could not reach the server. Check the connection and try again.';
  if (error.code === 'TIMEOUT') return 'The server took too long to answer. Try again.';
  const base = error.message || error.code;
  return error.requestId ? `${base} (request ${error.requestId})` : base;
}

/** The key was refused (wrong or missing). */
export const isKeyRejected = (error: unknown) =>
  isApiError(error) && (error.status === 401 || error.status === 403);

/** Server field errors as `{ 'business.code': message }`. */
export function serverFieldErrors(error: unknown): Record<string, string> {
  if (!isApiError(error)) return {};
  const fe = error.details?.fieldErrors;
  if (!fe || typeof fe !== 'object') return {};
  return Object.fromEntries(
    Object.entries(fe as Record<string, unknown>).filter(
      (e): e is [string, string] => typeof e[1] === 'string',
    ),
  );
}
