import { ApiError, isApiErrorBody } from './errors';

/** Per-request context the client attaches as headers. Tenant is derived server-side from the token. */
export interface ClientContext {
  accessToken?: string | null;
  locationId?: string | null;
  deviceId?: string | null;
  language?: string | null;
  /** This build's id, sent as X-App-Version so the server's error journal knows the app. */
  appVersion?: string | null;
}

export interface ApiClientOptions {
  baseUrl: string;
  getContext: () => ClientContext;
  /** Called when the server rejects the session (401) and it can't be refreshed. */
  onUnauthenticated?: () => void;
  /**
   * Gets a new access token (refresh cookie) after a 401; resolves whether it worked. The client
   * runs one refresh at a time for every waiting request, then retries each request once.
   */
  refresh?: () => Promise<boolean>;
  fetchImpl?: typeof fetch;
  /**
   * Give up on a request after this many ms (default {@link DEFAULT_TIMEOUT_MS}; 0 = never) and
   * throw `TIMEOUT`, so a stalled connection ends in an error the user can retry instead of an
   * endless spinner. Covers the whole exchange, response body included.
   */
  timeoutMs?: number;
}

/** 30 s: long enough for a large list on a poor 3G link, short enough that a stall surfaces. */
export const DEFAULT_TIMEOUT_MS = 30_000;

type QueryScalar = string | number | boolean | null | undefined;
/** Arrays serialise as repeated keys: `?id=a&id=b`. */
export type QueryValue = QueryScalar | readonly QueryScalar[];

export interface RequestOptions {
  query?: Record<string, QueryValue>;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Overrides the client's `timeoutMs` for this request. */
  timeoutMs?: number;
}

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface ApiClient {
  request<T>(method: HttpMethod, path: string, options?: RequestOptions): Promise<T>;
  get<T>(path: string, options?: Omit<RequestOptions, 'body'>): Promise<T>;
  post<T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'body'>): Promise<T>;
  patch<T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'body'>): Promise<T>;
  put<T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'body'>): Promise<T>;
  delete<T>(path: string, options?: Omit<RequestOptions, 'body'>): Promise<T>;
}

function buildUrl(baseUrl: string, path: string, query?: Record<string, QueryValue>): string {
  const base = baseUrl.replace(/\/$/, '');
  const url = `${base}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return url;
  const params = new URLSearchParams();
  const keep = (v: QueryScalar): v is string | number | boolean =>
    v !== undefined && v !== null && v !== '';
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const item of value) if (keep(item)) params.append(key, String(item));
    } else if (keep(value as QueryScalar)) {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

/**
 * Money-moving POSTs that carry an `Idempotency-Key` (backend P1-01 §12): the server stores
 * key + response for 24 h and replays it, so a sale or payment retried after a timeout or a
 * dropped connection is recorded once. Matched on the path the client actually sends.
 */
const IDEMPOTENT_POSTS = [
  /\/orders$/,
  /\/orders\/[^/]+\/(payments|returns)$/,
  /\/customers\/[^/]+\/payments$/,
];

/** A retry of the same request reuses its key for this long; later, the same body is a new sale. */
export const IDEMPOTENCY_KEY_TTL_MS = 10 * 60_000;

function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // randomUUID needs a secure context and Safari 15.4+; same shape from getRandomValues.
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Whether the server may have applied a failed request (so a retry must reuse its key). */
const outcomeUnknown = (error: unknown) =>
  !(error instanceof ApiError) || error.status === 0 || error.status >= 500;

/** Login, refresh and logout answer 401 for their own reasons: never refresh around them. */
const isAuthPath = (path: string) => /\/auth\//.test(path);

export function createApiClient(options: ApiClientOptions): ApiClient {
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  // Single flight: requests that fail together share one refresh.
  let refreshing: Promise<boolean> | null = null;
  const refreshOnce = (refresh: () => Promise<boolean>) => {
    refreshing ??= refresh()
      .catch(() => false)
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  };

  // Keys of money-moving requests whose outcome is unknown, by method + path + body: retrying
  // the same request (re-tap after a timeout) sends the same key. Dropped on any definite answer.
  const pendingKeys = new Map<string, { key: string; expires: number }>();

  async function request<T>(method: HttpMethod, path: string, opts: RequestOptions = {}) {
    if (method !== 'POST' || !IDEMPOTENT_POSTS.some((re) => re.test(path))) {
      return requestOnce<T>(method, path, opts);
    }
    const id = `${path} ${JSON.stringify(opts.body ?? null)}`;
    const now = Date.now();
    for (const [k, v] of pendingKeys) if (v.expires <= now) pendingKeys.delete(k);
    const key = pendingKeys.get(id)?.key ?? newIdempotencyKey();
    pendingKeys.set(id, { key, expires: now + IDEMPOTENCY_KEY_TTL_MS });
    try {
      const result = await requestOnce<T>(method, path, {
        ...opts,
        headers: { ...opts.headers, 'Idempotency-Key': key },
      });
      pendingKeys.delete(id);
      return result;
    } catch (error) {
      if (!outcomeUnknown(error)) pendingKeys.delete(id);
      throw error;
    }
  }

  async function requestOnce<T>(method: HttpMethod, path: string, opts: RequestOptions) {
    try {
      return await send<T>(method, path, opts);
    } catch (error) {
      const { refresh } = options;
      const expired =
        error instanceof ApiError &&
        error.code === 'UNAUTHENTICATED' &&
        !isAuthPath(path) &&
        !!options.getContext().accessToken;
      if (!expired || !refresh) {
        if (error instanceof ApiError && error.code === 'UNAUTHENTICATED') {
          options.onUnauthenticated?.();
        }
        throw error;
      }
      if (!(await refreshOnce(refresh))) {
        options.onUnauthenticated?.();
        throw error;
      }
      try {
        return await send<T>(method, path, opts);
      } catch (retryError) {
        if (retryError instanceof ApiError && retryError.code === 'UNAUTHENTICATED') {
          options.onUnauthenticated?.();
        }
        throw retryError;
      }
    }
  }

  async function send<T>(method: HttpMethod, path: string, opts: RequestOptions): Promise<T> {
    const ctx = options.getContext();
    const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (ctx.accessToken) headers.Authorization = `Bearer ${ctx.accessToken}`;
    if (ctx.locationId) headers['X-Location-Id'] = ctx.locationId;
    if (ctx.deviceId) headers['X-Device-Id'] = ctx.deviceId;
    if (ctx.language) headers['Accept-Language'] = ctx.language;
    if (ctx.appVersion) headers['X-App-Version'] = ctx.appVersion;

    // Our own controller, not AbortSignal.any/timeout: older iPad Safari tills lack them.
    const controller = new AbortController();
    const timeoutMs = opts.timeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timedOut = false;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeoutMs)
        : undefined;
    const callerSignal = opts.signal;
    const abortFromCaller = () => controller.abort();
    if (callerSignal?.aborted) controller.abort();
    else callerSignal?.addEventListener('abort', abortFromCaller, { once: true });

    let response: Response;
    let text: string;
    try {
      response = await doFetch(buildUrl(options.baseUrl, path, opts.query), {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: controller.signal,
        // The refresh token lives in an httpOnly cookie (backend P1-02 §A4).
        credentials: 'include',
      });
      text = await response.text();
    } catch (cause) {
      if (timedOut) throw new ApiError('TIMEOUT', 'The server took too long to respond', 0);
      // The caller cancelled (e.g. TanStack Query dropped the query): pass the abort through.
      if (callerSignal?.aborted) throw callerSignal.reason ?? cause;
      if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
      throw new ApiError('NETWORK_ERROR', 'Unable to reach the server', 0);
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', abortFromCaller);
    }

    const requestId = response.headers.get('X-Request-Id') ?? undefined;
    let data: unknown = undefined;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    if (!response.ok) {
      if (isApiErrorBody(data)) {
        // Only a rejected session ends it (handled in request) — a wrong employee PIN must not.
        const { code, message, details, ref } = data.error;
        throw new ApiError(code, message, response.status, {
          requestId: data.error.requestId ?? requestId,
          ...(ref ? { ref } : {}),
          ...(details ? { details } : {}),
        });
      }
      throw new ApiError(
        response.status === 401 ? 'UNAUTHENTICATED' : 'INTERNAL_ERROR',
        response.statusText || 'Request failed',
        response.status,
        requestId ? { requestId } : {},
      );
    }

    return data as T;
  }

  return {
    request,
    get: (path, opts) => request('GET', path, opts),
    post: (path, body, opts) => request('POST', path, { ...opts, body }),
    patch: (path, body, opts) => request('PATCH', path, { ...opts, body }),
    put: (path, body, opts) => request('PUT', path, { ...opts, body }),
    delete: (path, opts) => request('DELETE', path, opts),
  };
}
