# Frontend ticket OFFLINE-20: small a11y issues on Offline sync and Day end

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                           |
| -------- | ------------------------------------------------------------------------- |
| Side     | **Frontend**                                                              |
| Priority | P4                                                                        |
| Raised   | 2026-12-09                                                                |
| Found by | `e2e/offline/45-pages.offline.ts` (axe, wcag2a/aa)                        |
| Code     | `offline-sync-page.tsx` tabs; classic shell header; primary button colour |

## Findings (serious, axe)

- Offline sync: tab `aria-controls="radix-…-content-OPEN"` points at a panel that isn't rendered
  (`aria-valid-attr-value`). Render `TabsContent` or drop the tabs' `aria-controls`.
- Both pages at 390 px: a header button `.h-11 … border-white/30` has no accessible name (`button-name`), shell-wide.
- Day end: "Close day" `#fafafa` on `#d5455d` = 4.15:1 (`color-contrast`, needs 4.5), tenant primary colour.

No sideways scroll at 390 / 1024 px; Tamil and Sinhala show no raw keys.

## Fixed 2026-12-09 (verified)

Offline sync tabs fixed; Sign out has a label; brand colour: the text colour is picked for contrast, and a mid-tone oklch colour (the picker's red `oklch(0.6 0.18 15)`, 4.1:1 with white or black) is darkened in lightness, same hue, until white text reaches 4.5:1 (`lib/brand-colour.ts`). e2e `45-pages`: axe none on /settings/offline-sync and /sales/day-end at 390 and 1024 px.

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
