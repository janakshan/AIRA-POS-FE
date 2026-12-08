# Backend ticket: allow `pageSize` up to 1000 on the catalog lists the POS downloads whole

|                |                                                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | `fetchAllPages` (`packages/api-client/src/real/http.ts`), `locationProducts.list`                                            |
| Priority       | Medium: POS start-up time                                                                                                    |
| Raised         | 2026-11-24                                                                                                                   |
| Status         | **Fixed on the server** — verified 2026-11-28 in the Dev tenant (BACKEND_RETEST_2026-11-28.md); frontend integration pending |
| Server checked | EC2 test server (us-east-1)                                                                                                  |

## Problem

When the POS opens, it downloads the whole sellable catalog of its location. The server caps
`pageSize` at 100, so Vinmeen's 274 products take 3 requests, and every request is one more round trip
to us-east-1 (~300 ms from Sri Lanka). The frontend now fetches pages 2..n in parallel, but the first
page still has to come back before the rest can start, because the client only learns `total` from it.

| Endpoint                                                     | Rows (Vinmeen) | Requests at 100 |
| ------------------------------------------------------------ | -------------- | --------------- |
| `GET /catalog/locations/{locationId}/products?include=stock` | 274            | 3               |
| `GET /catalog/products` (catalog admin, category counts)     | 605            | 7               |

Query time is not the issue: a 100-row page (~309 ms) returns as fast as a 4-row list such as
`GET /pos-config/payment-methods` (~367 ms).

## Repro (curl)

```bash
curl -s "$API/api/v1/catalog/locations/loc_MAIN/products?page=1&pageSize=1000&include=stock&enabled=true" \
  -H "Authorization: Bearer $TOKEN" -H "X-Location-Id: loc_MAIN"
# 400 {"error":{"code":"VALIDATION_FAILED","message":["pageSize must not be greater than 100"], ...}}
```

## Requested change

- `GET /catalog/locations/{locationId}/products`: allow `pageSize` up to **1000**. Keep the default at 100.
- `GET /catalog/products`: same (see retest note).

**Retest 2026-11-24:** `GET /catalog/locations/{locationId}/products?pageSize=1000` still → 400
`pageSize must not be greater than 100`. `GET /catalog/products?pageSize=1000` → 200, but only 100 items
(of `total: 605`), so its cap is now silent rather than raised: please let it return up to 1000 too.

## Acceptance

- The repro returns 200 with all 274 rows, `total: 274`, `hasMore: false`.
- `pageSize=1001` still returns 400.

The frontend change after this ships is one line: the page size in `fetchAllPages`.
