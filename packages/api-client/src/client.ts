import { ApiError, isApiErrorBody, retryAfterSeconds } from './errors';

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
  /** Same for writes (default {@link DEFAULT_WRITE_TIMEOUT_MS}; 0 = never). */
  writeTimeoutMs?: number;
  /**
   * Told about every finished exchange (offline plan §5.2): how long it took and whether the
   * server answered. The connection monitor uses it to notice a slow or dead connection.
   */
  onRequestDone?: (info: RequestDoneInfo) => void;
  /**
   * Where the keys of unanswered sales and payments are kept, so a retry after a page reload
   * still sends the same key (localStorage in the app). Only the {@link PERSISTED_KEY_PATHS}.
   */
  keyStore?: KeyStore;
}

/** The part of Storage the client uses to keep idempotency keys across a reload. */
/** One finished exchange, for the connection monitor. */
export interface RequestDoneInfo {
  method: HttpMethod;
  path: string;
  /** Time from sending to the whole answer (or the failure). */
  ms: number;
  /** `answered`: the server replied (any status); `network` / `timeout`: it didn't. */
  outcome: 'answered' | 'network' | 'timeout';
  /** HTTP status when answered. */
  status?: number;
}

export interface KeyStore {
  getItem(name: string): string | null | Promise<string | null>;
  setItem(name: string, value: string): unknown;
}

/** 30 s: long enough for a large list on a poor 3G link, short enough that a stall surfaces. */
export const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * Writes (POST / PUT / PATCH / DELETE) give up sooner (FRONTEND_TICKET_OFFLINE_00, B5): a write
 * carries a small body, and a cashier waiting 30 s at the counter has already given up. A retry
 * sends the same Idempotency-Key, so a write that did reach the server is never applied twice.
 */
export const DEFAULT_WRITE_TIMEOUT_MS = 15_000;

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
  /**
   * ETag of the copy the caller already has (sent as `If-None-Match`). A `304 Not Modified` then
   * resolves to `undefined` instead of failing: keep the copy (FRONTEND_TICKET_PERF_09).
   */
  ifNoneMatch?: string;
  /** Called with the answer's status and ETag before the body is returned. */
  onResponse?: (info: { status: number; etag: string | null }) => void;
  /**
   * OFFLINE-10: sign the request as the paired till (`X-Device-Key`) instead of the signed-in
   * user. No access token is sent, and a 401 neither renews the session nor signs anyone out:
   * the key, not the session, was refused.
   */
  deviceKey?: string;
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
 * Every signed-in write carries an `Idempotency-Key` (pos_backend 08195ed): the server keeps
 * key + answer for 24 h and replays it, so a request retried after a timeout, a dropped
 * connection or a double tap is applied once. Login, refresh and logout are not signed in.
 */
const isKeyedWrite = (method: HttpMethod, path: string) => method !== 'GET' && !isAuthPath(path);

/**
 * Sales and payments, whose unanswered keys are also kept across a page reload (FRONTEND_GUIDE
 * 2026-12-03 §2.1): a till reloaded after a timeout sends the same sale again with its key.
 * Matched on the path the client actually sends. Others stay in memory: bodies such as an
 * employee PIN must never reach storage.
 */
const PERSISTED_KEY_PATHS = [
  /\/orders$/,
  /\/orders\/[^/]+\/(payments|returns)$/,
  /\/customers\/[^/]+\/payments$/,
];

/** A retry of the same request reuses its key for this long; later, the same body is a new sale. */
export const IDEMPOTENCY_KEY_TTL_MS = 10 * 60_000;

const KEY_STORE_NAME = 'rbp.idempotencyKeys';

/** How often a write is sent again while the server says its first copy is still running. */
const IN_PROGRESS_RETRIES = 10;

function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // randomUUID needs a secure context and Safari 15.4+; same shape from getRandomValues.
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 53-bit string hash (cyrb53): stored keys are filed under it, not under the request body. */
function hashOf(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Whether the server may have applied a failed request (so a retry must reuse its key). */
const outcomeUnknown = (error: unknown) =>
  !(error instanceof ApiError) || error.status === 0 || error.status >= 500;

/**
 * A refresh that couldn't reach the server (no network, timeout, 5xx) says nothing about the
 * session: the cookie may still be good. Only a definite answer from the server ends it
 * (FRONTEND_TICKET_OFFLINE_00, B2).
 */
const unreachable = (error: unknown) =>
  error instanceof ApiError && (error.status === 0 || error.status >= 500);

type RefreshResult = 'ok' | 'rejected' | 'unreachable';

/** The server's own code, before `withNormalizedErrors` maps it (real mode). */
const serverCode = (error: unknown): string | undefined =>
  error instanceof ApiError ? (error.code as string) : undefined;

/** Wait `ms`, or stop early (rejecting) when the caller cancels. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', stop, { once: true });
  });
}

const waitMs = (error: ApiError, fallbackSeconds: number) =>
  1000 * (retryAfterSeconds(error) ?? fallbackSeconds);

/** Login, refresh and logout answer 401 for their own reasons: never refresh around them. */
const isAuthPath = (path: string) => /\/auth\//.test(path);

/**
 * Renew the access token this long before it expires (FRONTEND_TICKET_PERF_05). Waiting for the
 * 401 cost one action every 15 minutes two extra round trips (failed request, refresh, resend).
 */
export const REFRESH_AHEAD_MS = 60_000;
/** Longest wait a renewal timer is set for (one day). */
const MAX_TIMER_MS = 24 * 60 * 60_000;

/** When a JWT access token expires (ms since epoch), or null when it isn't a readable JWT. */
export function tokenExpiry(token: string): number | null {
  try {
    // A JWT has three parts (header.payload.signature); mock-mode tokens don't, and are left to
    // the 401 path.
    const parts = token.split('.');
    const part = parts[1];
    if (parts.length !== 3 || !part) return null;
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    return null;
  }
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  // Single flight: requests that fail together share one refresh.
  let refreshing: Promise<RefreshResult> | null = null;
  const refreshOnce = (refresh: () => Promise<boolean>) => {
    refreshing ??= refresh()
      .then((ok): RefreshResult => (ok ? 'ok' : 'rejected'))
      .catch((error: unknown): RefreshResult => (unreachable(error) ? 'unreachable' : 'rejected'))
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  };

  // Renew ahead of expiry: a timer per token, plus a check before each request for when the timer
  // couldn't run (a sleeping tablet or tab). The 401 path below stays as the fallback.
  let plannedFor: string | null = null;
  let renewTimer: ReturnType<typeof setTimeout> | undefined;
  const renewIfDue = (path: string): Promise<unknown> | undefined => {
    const { refresh } = options;
    const token = options.getContext().accessToken;
    if (!refresh || !token || isAuthPath(path)) return undefined;
    const expires = tokenExpiry(token);
    if (expires === null) return undefined;
    if (plannedFor !== token) {
      plannedFor = token;
      if (renewTimer) clearTimeout(renewTimer);
      const wait = expires - Date.now() - REFRESH_AHEAD_MS;
      // setTimeout fires at once past ~24.8 days; a token that long-lived needs no timer.
      if (wait < MAX_TIMER_MS) {
        renewTimer = setTimeout(
          () => {
            if (options.getContext().accessToken === token) void refreshOnce(refresh);
          },
          Math.max(0, wait),
        );
        (renewTimer as { unref?: () => void }).unref?.();
      }
    }
    // Already within the margin (the timer was late): renew first. If that fails (offline), the
    // request still goes with the old token and the usual 401 handling decides.
    if (expires - Date.now() < REFRESH_AHEAD_MS / 2) return refreshOnce(refresh);
    return undefined;
  };

  // Keys of writes whose outcome is unknown, by method + path + body: retrying the same request
  // (re-tap after a timeout) sends the same key. Dropped on any definite answer.
  type Pending = { key: string; expires: number };
  const pendingKeys = new Map<string, Pending>();
  const store = options.keyStore;
  // Sales and payments from before a reload, filed by hash (loaded once, on the first write).
  let stored: Promise<Map<string, Pending>> | null = null;
  const loadStored = () =>
    (stored ??= Promise.resolve()
      .then(() => store?.getItem(KEY_STORE_NAME))
      .then((raw) => {
        const parsed: unknown = raw ? JSON.parse(raw) : {};
        const entries = Object.entries(parsed && typeof parsed === 'object' ? parsed : {});
        return new Map(
          entries.filter(
            (e): e is [string, Pending] =>
              typeof e[1]?.key === 'string' && typeof e[1]?.expires === 'number',
          ),
        );
      })
      .catch(() => new Map<string, Pending>()));
  const saveStored = (map: Map<string, Pending>) => {
    try {
      void store?.setItem(KEY_STORE_NAME, JSON.stringify(Object.fromEntries(map)));
    } catch {
      /* storage full or blocked: the key still lives in memory */
    }
  };

  async function request<T>(method: HttpMethod, path: string, opts: RequestOptions = {}) {
    if (!isKeyedWrite(method, path))
      return retryWhenBusy(() => requestOnce<T>(method, path, opts), opts);
    const id = `${method} ${path} ${JSON.stringify(opts.body ?? null)}`;
    const persist = !!store && method === 'POST' && PERSISTED_KEY_PATHS.some((re) => re.test(path));
    const persisted = persist ? await loadStored() : null;
    const hash = persisted ? hashOf(id) : '';
    const now = Date.now();
    for (const [k, v] of pendingKeys) if (v.expires <= now) pendingKeys.delete(k);
    if (persisted) for (const [k, v] of persisted) if (v.expires <= now) persisted.delete(k);
    const key = pendingKeys.get(id)?.key ?? persisted?.get(hash)?.key ?? newIdempotencyKey();
    const entry = { key, expires: now + IDEMPOTENCY_KEY_TTL_MS };
    pendingKeys.set(id, entry);
    if (persisted) {
      persisted.set(hash, entry);
      saveStored(persisted);
    }
    const forget = () => {
      pendingKeys.delete(id);
      if (persisted?.delete(hash)) saveStored(persisted);
    };
    const keyed = { ...opts, headers: { ...opts.headers, 'Idempotency-Key': key } };
    try {
      const result = await retryWhenBusy(async () => {
        // 409 IDEMPOTENCY_IN_PROGRESS: the first copy (double tap, retry after a stall) is
        // still running. Wait as asked and send the same request again: it then replays.
        for (let attempt = 0; ; attempt++) {
          try {
            return await requestOnce<T>(method, path, keyed);
          } catch (error) {
            if (serverCode(error) !== 'IDEMPOTENCY_IN_PROGRESS' || attempt >= IN_PROGRESS_RETRIES)
              throw error;
            await pause(waitMs(error as ApiError, 1), opts.signal);
          }
        }
      }, opts);
      forget();
      return result;
    } catch (error) {
      // In progress after every retry: the first copy may still finish, so keep its key.
      if (!outcomeUnknown(error) && serverCode(error) !== 'IDEMPOTENCY_IN_PROGRESS') forget();
      throw error;
    }
  }

  /**
   * 503 SERVER_BUSY: the server gave up (a lock, a slow query) and saved nothing. Send it once
   * more after the wait it asks for (`Retry-After`); a write goes with the same key.
   */
  async function retryWhenBusy<T>(send: () => Promise<T>, opts: RequestOptions): Promise<T> {
    try {
      return await send();
    } catch (error) {
      if (serverCode(error) !== 'SERVER_BUSY') throw error;
      await pause(waitMs(error as ApiError, 2), opts.signal);
      return send();
    }
  }

  async function requestOnce<T>(method: HttpMethod, path: string, opts: RequestOptions) {
    if (opts.deviceKey) return send<T>(method, path, opts);
    // Only waits when a renewal is actually due, so a request otherwise starts at once.
    const renewing = renewIfDue(path);
    if (renewing) await renewing;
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
      const renewed = await refreshOnce(refresh);
      if (renewed === 'unreachable') {
        // Keep the session: the cashier stays signed in and the request fails as a connection
        // problem, which the till handles like any other (retry, or work offline).
        throw new ApiError('NETWORK_ERROR', 'Unable to reach the server', 0);
      }
      if (renewed === 'rejected') {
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
    // The server reads the device key only when no token comes with it (sync-auth.guard.ts).
    if (opts.deviceKey) headers['X-Device-Key'] = opts.deviceKey;
    else if (ctx.accessToken) headers.Authorization = `Bearer ${ctx.accessToken}`;
    if (ctx.locationId) headers['X-Location-Id'] = ctx.locationId;
    if (ctx.deviceId) headers['X-Device-Id'] = ctx.deviceId;
    if (ctx.language) headers['Accept-Language'] = ctx.language;
    if (ctx.appVersion) headers['X-App-Version'] = ctx.appVersion;
    if (opts.ifNoneMatch) headers['If-None-Match'] = opts.ifNoneMatch;

    // Our own controller, not AbortSignal.any/timeout: older iPad Safari tills lack them.
    const controller = new AbortController();
    const timeoutMs =
      opts.timeoutMs ??
      (method === 'GET'
        ? (options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
        : (options.writeTimeoutMs ?? DEFAULT_WRITE_TIMEOUT_MS));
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
    const started = Date.now();
    const done = (outcome: RequestDoneInfo['outcome'], status?: number) => {
      try {
        options.onRequestDone?.({ method, path, ms: Date.now() - started, outcome, status });
      } catch {
        /* an observer must never break a request */
      }
    };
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
      if (timedOut) {
        done('timeout');
        throw new ApiError('TIMEOUT', 'The server took too long to respond', 0);
      }
      // The caller cancelled (e.g. TanStack Query dropped the query): pass the abort through.
      if (callerSignal?.aborted) throw callerSignal.reason ?? cause;
      if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
      done('network');
      throw new ApiError('NETWORK_ERROR', 'Unable to reach the server', 0);
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', abortFromCaller);
    }

    done('answered', response.status);
    const requestId = response.headers.get('X-Request-Id') ?? undefined;
    opts.onResponse?.({ status: response.status, etag: response.headers.get('ETag') });
    // Not modified: the caller keeps the copy it named in If-None-Match.
    if (response.status === 304 && opts.ifNoneMatch) return undefined as T;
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
        // Retry-After (409 IDEMPOTENCY_IN_PROGRESS, 503 SERVER_BUSY) when the body doesn't say.
        const header = Number(response.headers.get('Retry-After'));
        const wait =
          header > 0 && details?.retryAfterSeconds === undefined
            ? { retryAfterSeconds: header }
            : {};
        const merged = details || Object.keys(wait).length ? { ...details, ...wait } : undefined;
        throw new ApiError(code, message, response.status, {
          requestId: data.error.requestId ?? requestId,
          ...(ref ? { ref } : {}),
          ...(merged ? { details: merged } : {}),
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
