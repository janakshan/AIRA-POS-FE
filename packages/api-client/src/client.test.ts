import { describe, expect, it, vi } from 'vitest';
import { createApiClient, IDEMPOTENCY_KEY_TTL_MS, REFRESH_AHEAD_MS, tokenExpiry } from './client';
import { ApiError, errorRef, retryAfterSeconds } from './errors';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('createApiClient', () => {
  it('attaches context headers', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ ok: true }));
    const client = createApiClient({
      baseUrl: 'http://api.test/',
      getContext: () => ({ accessToken: 'tok', locationId: 'loc1', language: 'ta' }),
      fetchImpl,
    });
    await client.get('/api/v1/me', { query: { a: 1, b: undefined } });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('http://api.test/api/v1/me?a=1');
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tok');
    expect(headers['X-Location-Id']).toBe('loc1');
    expect(headers['Accept-Language']).toBe('ta');
  });

  it('sends If-None-Match and resolves a 304 to undefined (FRONTEND_TICKET_PERF_09)', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ items: [] }), { status: 200, headers: { ETag: 'W/"abc"' } }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: 'W/"abc"' } }));
    const client = createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl });
    const seen: { status: number; etag: string | null }[] = [];
    const first = await client.get('/menu', { onResponse: (r) => seen.push(r) });
    expect(first).toEqual({ items: [] });
    const second = await client.get('/menu', {
      ifNoneMatch: 'W/"abc"',
      onResponse: (r) => seen.push(r),
    });
    expect(second).toBeUndefined();
    expect((fetchImpl.mock.calls[1]![1]?.headers as Record<string, string>)['If-None-Match']).toBe(
      'W/"abc"',
    );
    expect(seen).toEqual([
      { status: 200, etag: 'W/"abc"' },
      { status: 304, etag: 'W/"abc"' },
    ]);
  });

  it('sends the app version for the server error journal', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ ok: true }));
    const client = createApiClient({
      baseUrl: '',
      getContext: () => ({ appVersion: '2026-11-30T10:00:00.000Z' }),
      fetchImpl,
    });
    await client.get('/x');
    const headers = fetchImpl.mock.calls[0]![1]?.headers as Record<string, string>;
    expect(headers['X-App-Version']).toBe('2026-11-30T10:00:00.000Z');
  });

  it('keeps the error reference the server gives, else makes it from the request id', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'INTERNAL_ERROR',
              message: 'x',
              requestId: 'req_01ABC',
              ref: 'NZBVXEE0',
            },
          },
          500,
        ),
      )
      .mockResolvedValueOnce(
        new Response('', { status: 502, headers: { 'X-Request-Id': 'req_01m8-dsym3s2jme9' } }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: 'RATE_LIMITED', message: 'x', details: { retryAfterSeconds: 42 } } },
          429,
        ),
      );
    const client = createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl });
    await expect(client.get('/a')).rejects.toMatchObject({ ref: 'NZBVXEE0' });
    await expect(client.get('/b')).rejects.toMatchObject({ ref: 'M3S2JME9' });
    expect(errorRef('req_01m8-dsym3s2jme9')).toBe('M3S2JME9');
    const limited = await client.get('/c').catch((e: unknown) => e);
    expect(limited).toBeInstanceOf(ApiError);
    expect(retryAfterSeconds(limited as ApiError)).toBe(42);
  });

  it('serialises booleans and repeats array keys; sends PUT bodies', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(jsonResponse({ ok: true })));
    const client = createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl });
    await client.get('/p', { query: { active: true, id: ['a', '', 'b'], page: 0, q: '' } });
    expect(fetchImpl.mock.calls[0]![0]).toBe('/p?active=true&id=a&id=b&page=0');

    await client.put('/p/1', { name: 'x' });
    const [, init] = fetchImpl.mock.calls[1]!;
    expect(init?.method).toBe('PUT');
    expect(init?.body).toBe('{"name":"x"}');
  });

  it('maps error bodies to ApiError with stable codes', async () => {
    const onUnauthenticated = vi.fn();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'no' } }, 401));
    const client = createApiClient({
      baseUrl: '',
      getContext: () => ({}),
      fetchImpl,
      onUnauthenticated,
    });
    await expect(client.get('/x')).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
    expect(onUnauthenticated).toHaveBeenCalled();
  });

  it('maps network failures to NETWORK_ERROR', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    const client = createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl });
    const error = await client.get('/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('NETWORK_ERROR');
  });
});

describe('request timeout', () => {
  /** A fetch that never answers, but rejects like the browser's when its signal aborts. */
  const hangingFetch = () =>
    vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        }),
    );

  it('gives up after timeoutMs with TIMEOUT', async () => {
    const client = createApiClient({
      baseUrl: '',
      getContext: () => ({}),
      fetchImpl: hangingFetch(),
      timeoutMs: 20,
    });
    await expect(client.get('/slow')).rejects.toMatchObject({ code: 'TIMEOUT', status: 0 });
  });

  it('lets one request override the client timeout', async () => {
    const client = createApiClient({
      baseUrl: '',
      getContext: () => ({}),
      fetchImpl: hangingFetch(),
      timeoutMs: 60_000,
    });
    await expect(client.get('/slow', { timeoutMs: 20 })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
  });

  it('gives writes their own, shorter timeout (B5)', async () => {
    const client = createApiClient({
      baseUrl: '',
      getContext: () => ({}),
      fetchImpl: hangingFetch(),
      timeoutMs: 60_000,
      writeTimeoutMs: 20,
    });
    await expect(client.post('/orders', { body: {} })).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('times out a response whose body stalls', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
      const body = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () =>
            controller.error(new DOMException('aborted', 'AbortError')),
          );
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    });
    const client = createApiClient({
      baseUrl: '',
      getContext: () => ({}),
      fetchImpl,
      timeoutMs: 20,
    });
    await expect(client.get('/stalls')).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('passes a caller abort through as an AbortError, not a timeout', async () => {
    const client = createApiClient({
      baseUrl: '',
      getContext: () => ({}),
      fetchImpl: hangingFetch(),
      timeoutMs: 60_000,
    });
    const caller = new AbortController();
    const pending = client.get('/x', { signal: caller.signal });
    caller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not fire after a fast response', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ ok: true }));
      const client = createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl });
      await expect(client.get('/fast')).resolves.toEqual({ ok: true });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('session handling', () => {
  it('does not end the session for non-auth 4xx errors', async () => {
    const onUnauthenticated = vi.fn();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ error: { code: 'INVALID_PIN', message: 'no' } }, 422));
    const client = createApiClient({
      baseUrl: '',
      getContext: () => ({}),
      fetchImpl,
      onUnauthenticated,
    });
    await expect(client.post('/x')).rejects.toMatchObject({ code: 'INVALID_PIN' });
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });
});

describe('access-token refresh', () => {
  const unauthorized = () =>
    jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'r' } }, 401);

  function setup(refreshResult: boolean | Error) {
    let token = 'old';
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
      const auth = (init?.headers as Record<string, string>).Authorization;
      return Promise.resolve(auth === 'Bearer new' ? jsonResponse({ ok: true }) : unauthorized());
    });
    const refresh = vi.fn(async () => {
      if (refreshResult instanceof Error) throw refreshResult;
      if (refreshResult) token = 'new';
      return refreshResult;
    });
    const onUnauthenticated = vi.fn();
    const client = createApiClient({
      baseUrl: '',
      getContext: () => ({ accessToken: token }),
      fetchImpl,
      refresh,
      onUnauthenticated,
    });
    return { client, fetchImpl, refresh, onUnauthenticated };
  }

  it('refreshes once for requests that fail together, then retries each once', async () => {
    const { client, fetchImpl, refresh, onUnauthenticated } = setup(true);
    await expect(Promise.all([client.get('/a'), client.get('/b')])).resolves.toEqual([
      { ok: true },
      { ok: true },
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it('signs out when the refresh fails or throws', async () => {
    for (const result of [false, new Error('down')]) {
      const { client, onUnauthenticated } = setup(result);
      await expect(client.get('/a')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
      expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the session when the refresh could not reach the server (B2)', async () => {
    for (const result of [
      new ApiError('NETWORK_ERROR', 'offline', 0),
      new ApiError('TIMEOUT', 'slow', 0),
      new ApiError('INTERNAL_ERROR', 'down', 502),
    ]) {
      const { client, onUnauthenticated } = setup(result);
      await expect(client.get('/a')).rejects.toMatchObject({ code: 'NETWORK_ERROR', status: 0 });
      expect(onUnauthenticated).not.toHaveBeenCalled();
    }
  });

  it('signs a device-key request as the till: no token, no refresh, no sign-out (OFFLINE-10)', async () => {
    const { client, fetchImpl, refresh, onUnauthenticated } = setup(true);
    await expect(
      client.post('/api/v1/sync/upload', { records: [] }, { deviceKey: 'dev_1.secret' }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const headers = fetchImpl.mock.calls[0]![1]?.headers as Record<string, string>;
    expect(headers['X-Device-Key']).toBe('dev_1.secret');
    expect(headers.Authorization).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it('never refreshes around the auth routes themselves', async () => {
    const { client, refresh, onUnauthenticated } = setup(true);
    await expect(client.post('/api/v1/auth/refresh')).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(onUnauthenticated).toHaveBeenCalled();
  });

  it('sends cookies so the refresh cookie reaches the API', async () => {
    const { client, fetchImpl } = setup(true);
    await client.get('/a');
    expect(fetchImpl.mock.calls[0]![1]?.credentials).toBe('include');
  });
});

describe('idempotency keys', () => {
  const keyOf = (fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>, call: number) =>
    (fetchImpl.mock.calls[call]![1]?.headers as Record<string, string>)['Idempotency-Key'];
  const setup = (...outcomes: (() => Promise<Response>)[]) => {
    const fetchImpl = vi.fn<typeof fetch>();
    for (const outcome of outcomes) fetchImpl.mockImplementationOnce(outcome);
    fetchImpl.mockImplementation(() => Promise.resolve(jsonResponse({ ok: true })));
    return {
      fetchImpl,
      client: createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl }),
    };
  };
  const offline = () => Promise.reject(new TypeError('Failed to fetch'));
  const cart = { lines: [{ productId: 'prd_1', quantity: 1 }] };

  it('sends a key on every signed-in write, not on reads or the auth routes', async () => {
    const { fetchImpl, client } = setup();
    await client.post('/api/v1/orders', cart);
    await client.post('/api/v1/orders/ord_1/payments', { amount: 100 });
    await client.put('/api/v1/orders/ord_1/lines', cart);
    await client.post('/api/v1/staff/cash-shifts/sft_1/events', { amountMinor: 100 });
    await client.delete('/api/v1/orders/ord_1/adjustments/adj_1');
    await client.get('/api/v1/orders');
    await client.post('/api/v1/auth/login', { email: 'a', password: 'b' });
    for (const call of [0, 1, 2, 3, 4]) expect(keyOf(fetchImpl, call)).toMatch(/^[0-9a-f-]{36}$/);
    expect(keyOf(fetchImpl, 5)).toBeUndefined();
    expect(keyOf(fetchImpl, 6)).toBeUndefined();
    expect(new Set([0, 1, 2, 3, 4].map((c) => keyOf(fetchImpl, c))).size).toBe(5);
  });

  it('reuses the key when the same request is retried after an unknown outcome', async () => {
    const { fetchImpl, client } = setup(offline, () => Promise.resolve(jsonResponse({}, 502)));
    await expect(client.post('/api/v1/orders', cart)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    await expect(client.post('/api/v1/orders', cart)).rejects.toMatchObject({ status: 502 });
    await client.post('/api/v1/orders', cart);
    expect(keyOf(fetchImpl, 1)).toBe(keyOf(fetchImpl, 0));
    expect(keyOf(fetchImpl, 2)).toBe(keyOf(fetchImpl, 0));
    // Succeeded: the next identical sale is a new one.
    await client.post('/api/v1/orders', cart);
    expect(keyOf(fetchImpl, 3)).not.toBe(keyOf(fetchImpl, 0));
  });

  it('uses a new key after a definite rejection or for a different body', async () => {
    const { fetchImpl, client } = setup(
      () =>
        Promise.resolve(jsonResponse({ error: { code: 'VALIDATION_FAILED', message: 'x' } }, 400)),
      offline,
    );
    await expect(client.post('/api/v1/orders', cart)).rejects.toMatchObject({ status: 400 });
    await expect(client.post('/api/v1/orders', cart)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    await client.post('/api/v1/orders', { lines: [{ productId: 'prd_2', quantity: 1 }] });
    expect(keyOf(fetchImpl, 1)).not.toBe(keyOf(fetchImpl, 0));
    expect(keyOf(fetchImpl, 2)).not.toBe(keyOf(fetchImpl, 1));
  });

  it('forgets an unanswered key after the TTL', async () => {
    vi.useFakeTimers();
    try {
      const { fetchImpl, client } = setup(offline);
      await expect(client.post('/api/v1/orders', cart)).rejects.toMatchObject({
        code: 'NETWORK_ERROR',
      });
      vi.setSystemTime(Date.now() + IDEMPOTENCY_KEY_TTL_MS + 1);
      await client.post('/api/v1/orders', cart);
      expect(keyOf(fetchImpl, 1)).not.toBe(keyOf(fetchImpl, 0));
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the key across the refresh-and-retry of a 401', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'x' } }, 401),
      )
      .mockResolvedValue(jsonResponse({ ok: true }));
    const client = createApiClient({
      baseUrl: '',
      getContext: () => ({ accessToken: 'old' }),
      fetchImpl,
      refresh: () => Promise.resolve(true),
    });
    await client.post('/api/v1/orders', cart);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(keyOf(fetchImpl, 1)).toBe(keyOf(fetchImpl, 0));
  });
});

describe('server answers to a keyed retry', () => {
  const keyOf = (fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>, call: number) =>
    (fetchImpl.mock.calls[call]![1]?.headers as Record<string, string>)['Idempotency-Key'];
  const cart = { lines: [{ productId: 'prd_1', quantity: 1 }] };
  const failure = (status: number, code: string, details?: object, headers?: object) => () =>
    Promise.resolve(
      new Response(JSON.stringify({ error: { code, message: code, details, ref: 'K6KMGDCM' } }), {
        status,
        headers: { 'Content-Type': 'application/json', ...headers },
      }),
    );
  const setup = (...outcomes: (() => Promise<Response>)[]) => {
    const fetchImpl = vi.fn<typeof fetch>();
    for (const outcome of outcomes) fetchImpl.mockImplementationOnce(outcome);
    fetchImpl.mockImplementation(() => Promise.resolve(jsonResponse({ id: 'ord_1' })));
    return {
      fetchImpl,
      client: createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl }),
    };
  };

  it('waits and sends the same key again while the first copy is still running', async () => {
    vi.useFakeTimers();
    try {
      const busy = failure(409, 'IDEMPOTENCY_IN_PROGRESS', { retryAfterSeconds: 1 });
      const { fetchImpl, client } = setup(busy, busy);
      const done = client.post('/api/v1/orders', cart);
      await vi.advanceTimersByTimeAsync(2000);
      await expect(done).resolves.toEqual({ id: 'ord_1' });
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(keyOf(fetchImpl, 2)).toBe(keyOf(fetchImpl, 0));
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a busy request once more after Retry-After, with the same key', async () => {
    vi.useFakeTimers();
    try {
      const { fetchImpl, client } = setup(
        failure(503, 'SERVER_BUSY', { reason: 'LOCK_TIMEOUT' }, { 'Retry-After': '2' }),
      );
      const done = client.post('/api/v1/orders/ord_1/payments', { amount: 100 });
      await vi.advanceTimersByTimeAsync(1999);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(done).resolves.toEqual({ id: 'ord_1' });
      expect(keyOf(fetchImpl, 1)).toBe(keyOf(fetchImpl, 0));
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up after the second busy answer, with the wait and reference', async () => {
    vi.useFakeTimers();
    try {
      const busy = failure(
        503,
        'SERVER_BUSY',
        { reason: 'STATEMENT_TIMEOUT' },
        { 'Retry-After': '2' },
      );
      const { fetchImpl, client } = setup(busy, busy);
      const done = client.get('/api/v1/orders');
      const seen = expect(done).rejects.toMatchObject({
        code: 'SERVER_BUSY',
        status: 503,
        ref: 'K6KMGDCM',
        details: { reason: 'STATEMENT_TIMEOUT', retryAfterSeconds: 2 },
      });
      await vi.advanceTimersByTimeAsync(2000);
      await seen;
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never retries IDEMPOTENCY_ALREADY_SAVED, and the next tap is a new request', async () => {
    const { fetchImpl, client } = setup(failure(409, 'IDEMPOTENCY_ALREADY_SAVED'));
    await expect(client.post('/api/v1/orders', cart)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_ALREADY_SAVED',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await client.post('/api/v1/orders', cart);
    expect(keyOf(fetchImpl, 1)).not.toBe(keyOf(fetchImpl, 0));
  });

  it("keeps an unanswered sale's key across a reload, filed by hash, until it succeeds", async () => {
    const saved = new Map<string, string>();
    const keyStore = {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(jsonResponse({ id: 'ord_1' }));
    const before = createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl, keyStore });
    const sale = { lines: [{ productId: 'prd_1', quantity: 1 }], customer: 'Kumar 0771234567' };
    await expect(before.post('/api/v1/orders', sale)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    expect(saved.get('rbp.idempotencyKeys')).not.toContain('Kumar');
    // The page reloads: a new client reads the stored key.
    const after = createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl, keyStore });
    await after.post('/api/v1/orders', sale);
    expect(keyOf(fetchImpl, 1)).toBe(keyOf(fetchImpl, 0));
    expect(JSON.parse(saved.get('rbp.idempotencyKeys')!)).toEqual({});
  });

  it('never stores the key of a write whose body may hold a PIN', async () => {
    const saved = new Map<string, string>();
    const keyStore = {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
    };
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    const client = createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl, keyStore });
    await expect(
      client.post('/api/v1/employee-verifications', { pin: '2222', action: 'pos.void' }),
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(saved.size).toBe(0);
  });
});

describe('renewing the access token before it expires (FRONTEND_TICKET_PERF_05)', () => {
  /** An unsigned JWT that expires `inMs` from now. */
  const jwt = (inMs: number, name = 'a') =>
    `h.${btoa(JSON.stringify({ sub: name, exp: Math.floor((Date.now() + inMs) / 1000) }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')}.sig`;

  function setup(first: string) {
    let token = first;
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(jsonResponse({ ok: true })));
    const refresh = vi.fn(async () => {
      token = jwt(15 * 60_000, 'renewed');
      return true;
    });
    const client = createApiClient({
      baseUrl: '',
      getContext: () => ({ accessToken: token }),
      fetchImpl,
      refresh,
    });
    const sentWith = () =>
      fetchImpl.mock.calls.map((c) => (c[1]?.headers as Record<string, string>).Authorization);
    return { client, refresh, sentWith, token: () => token };
  }

  it('reads the expiry of a JWT and nothing else', () => {
    expect(tokenExpiry(jwt(60_000))).toBeGreaterThan(Date.now());
    expect(tokenExpiry('not-a-jwt')).toBeNull();
    expect(tokenExpiry('a.b.c')).toBeNull();
    // Mock mode: "mock.<payload>" with exp in ms is not a JWT.
    expect(tokenExpiry(`mock.${btoa(JSON.stringify({ exp: Date.now() + 1000 }))}`)).toBeNull();
  });

  it('renews in the background a minute before expiry, so no request meets a 401', async () => {
    vi.useFakeTimers();
    try {
      const { client, refresh } = setup(jwt(15 * 60_000));
      await client.get('/a');
      expect(refresh).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(15 * 60_000 - REFRESH_AHEAD_MS + 1000);
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renews before sending when the token is about to expire (the timer could not run)', async () => {
    const { client, refresh, sentWith, token } = setup(jwt(10_000));
    await client.get('/a');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(sentWith()).toEqual([`Bearer ${token()}`]);
  });

  it('sets no timer for a token that lives longer than a day', async () => {
    vi.useFakeTimers();
    try {
      const { client, refresh } = setup(jwt(40 * 24 * 60 * 60_000));
      await client.get('/a');
      await vi.advanceTimersByTimeAsync(1000);
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves tokens it cannot read (mock mode) to the 401 path', async () => {
    const { client, refresh } = setup('opaque');
    await client.get('/a');
    expect(refresh).not.toHaveBeenCalled();
  });
});
