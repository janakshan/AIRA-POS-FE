/**
 * Cloudflare Worker for the real-mode deploy: proxies /api/* to the NestJS backend so the API is
 * same-origin with the SPA (no mixed content, no CORS, and the SameSite=Strict refresh cookie
 * works) — the production equivalent of the Vite dev proxy in apps/web/vite.config.ts.
 * Everything else is served from the static assets (wrangler.jsonc `assets`).
 */

interface Env {
  /** Backend origin, e.g. http://ec2-….ap-southeast-1.compute.amazonaws.com:8080 (wrangler.jsonc `vars`). */
  API_ORIGIN: string;
  ASSETS: { fetch(request: Request): Promise<Response> };
}

/** Drop the Domain attribute so the cookie belongs to this origin (Vite: cookieDomainRewrite ''). */
function rewriteSetCookie(cookie: string): string {
  return cookie
    .split(';')
    .filter((part) => !/^\s*domain\s*=/i.test(part))
    .join(';');
}

async function proxyApi(request: Request, env: Env): Promise<Response> {
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, env.API_ORIGIN);

  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.set('x-forwarded-host', incoming.host);
  headers.set('x-forwarded-proto', incoming.protocol.replace(':', ''));
  const clientIp = request.headers.get('cf-connecting-ip');
  if (clientIp) headers.set('x-forwarded-for', clientIp);

  const upstream = await fetch(target, {
    method: request.method,
    headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    redirect: 'manual',
  });

  const responseHeaders = new Headers(upstream.headers);
  const cookies = upstream.headers.getSetCookie();
  if (cookies.length > 0) {
    responseHeaders.delete('set-cookie');
    for (const cookie of cookies) responseHeaders.append('set-cookie', rewriteSetCookie(cookie));
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      try {
        return await proxyApi(request, env);
      } catch {
        return Response.json(
          { error: { code: 'UPSTREAM_UNAVAILABLE', message: 'API server unreachable' } },
          { status: 502 },
        );
      }
    }
    return env.ASSETS.fetch(request);
  },
};
