# Backend ticket: compress API responses (gzip/brotli)

|                |                                                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | none: server-side only                                                                                                       |
| Priority       | Medium: every screen, biggest on the POS                                                                                     |
| Raised         | 2026-11-24                                                                                                                   |
| Status         | **Fixed on the server** — verified 2026-11-28 in the Dev tenant (BACKEND_RETEST_2026-11-28.md); frontend integration pending |
| Server checked | EC2 test server (us-east-1)                                                                                                  |

## Problem

The API sends JSON uncompressed even when the client sends `Accept-Encoding: gzip`. One page of
`GET /catalog/locations/{locationId}/products?include=stock` is ~87 KB, and on the ~250 ms link to
us-east-1 it takes ~1.2 s to arrive: a large uncompressed response needs several round trips
(TCP slow start). A 1 KB response on the same link takes ~300 ms.

## Repro (curl)

```bash
curl -s -D - -o /dev/null -H 'Accept-Encoding: gzip' "$API/api/docs-json" \
  | grep -i 'content-encoding\|content-length'
# Content-Length: 84843          <- no Content-Encoding header
```

Same for any authenticated list, e.g. `/api/v1/catalog/locations/loc_MAIN/products?page=1&pageSize=100&include=stock`.

## Requested change

In `main.ts`, before the routes:

```ts
import compression from 'compression';
app.use(compression({ threshold: 1024 }));
```

Or enable gzip on the reverse proxy (nginx `gzip on; gzip_types application/json;`) once one is in
front of Nest (see ../todo/backend/BACKEND_TICKET_HTTPS.md). Use one or the other, not both.

## Acceptance

- `curl -H 'Accept-Encoding: gzip' -D - …/catalog/locations/loc_MAIN/products?…` shows
  `Content-Encoding: gzip`, and the body is roughly 5–10× smaller than now.
- Small responses (< 1 KB) and `204`s are unchanged.
- Through the Cloudflare Worker proxy (`/api/*` on the deployed site), the browser receives a
  compressed body (DevTools → Network: transferred size well below the resource size).
