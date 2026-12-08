# Backend ticket: serve the API over HTTPS (BE-03)

> **Status 2026-12-07:** **Open.** Waiting for a domain name (handover 2026-12-07). Code side partly ready (`trust proxy` loopback, Secure cookie in production).

|                |                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------- |
| Frontend ref   | `API_ORIGIN` (`wrangler.jsonc`), `VITE_API_PROXY_TARGET` (`apps/web/.env`)               |
| Priority       | High before go-live; do it with the region move (BACKEND_TICKET_REGION_MOVE.md)          |
| Raised         | 2026-11-24 (open since the first integration report as BE-03)                            |
| Status         | **Open** — 2026-11-28: still plain HTTP on :8080, nothing on 443 (ap-southeast-1 server) |
| Server checked | EC2 test server (us-east-1)                                                              |

## Problem

The API is plain HTTP on `ec2-54-235-158-156.compute-1.amazonaws.com:8080`. Browsers block an
HTTPS page from calling it (mixed content), so the deployed frontend proxies `/api/*` through a
Cloudflare Worker. That works, but:

- the Worker → API hop carries access tokens, PINs and the refresh token **unencrypted** over the
  public internet;
- it adds one more hop to every request;
- the refresh cookie can never be `Secure`.

## Requested change

- A domain name for the API (e.g. `api.<your-domain>`), with a TLS certificate (Let's Encrypt via
  nginx/Caddy, or an AWS ALB with ACM).
- Nest behind the proxy on localhost; port 8080 no longer open to the internet.
- `app.set('trust proxy', 1)` so client IPs and `secure` cookies work behind the proxy.
- Refresh cookie: add `Secure` (keep `HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth`).
- Redirect HTTP → HTTPS.

## Acceptance

- `curl -sI https://api.<domain>/api/docs-json` → 200 with a valid certificate.
- `curl -sI http://api.<domain>/…` → 301 to HTTPS.
- `nc -vz <host> 8080` from outside → refused/timeout.
- Login → refresh → logout works from the deployed site after the frontend switches `API_ORIGIN` to
  the HTTPS URL. Tell the frontend the new URL; that switch is a config change on our side.
