# Frontend ticket: a device can't be set back to "Same as the shop" screen style

|                    |                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------- |
| Severity           | Minor                                                                               |
| Screen             | Settings → Devices → Edit → Screen style                                            |
| Raised             | 2026-12-05, release test for 2026-12-06 (`fdc6025`)                                 |
| Suspected code     | `packages/api-client/src/real/settings.ts:343` (`uiMode: body.uiMode ?? undefined`) |
| At live-2026-11-30 | **Yes, same code** (settings.ts:332 at the tag). Not a regression                   |

## Steps

1. Waiter Tablet 1 → Screen style **Modern** → Save (works).
2. Edit again → **Same as the shop (Classic)** → Save.

## Expected

The device follows the shop again (`uiMode: null`).

## Actual

The dialog closes but the device stays Modern. `null` is turned into `undefined` and `compact()` drops it, so the
PATCH carries no `uiMode`. The server accepts `{"uiMode": null}` (checked with curl on localhost; the device was
restored that way after the test).

## Suggested fix

Send `uiMode: body.uiMode` (keep `null`) on update; keep `compact` from removing it.

## Fixed 2026-12-06 (working tree on top of `fdc6025`; committed 2026-12-08)

- Change: `packages/api-client/src/real/settings.ts`: the device update sends `uiMode: null` (back to the shop's style) instead of dropping it.
- Unit test: `real-api.test.ts`: update with uiMode null sends `"uiMode": null`.
- Retest on localhost:3000 (`apps/web/e2e/release/80-fix-retest.release.ts`): F6 retest: Waiter Tablet 1 → Modern → "Same as the shop" through the Devices screen; the server stores null. Report:
  `qa/release-2026-12-06/report.html#fixes`.
