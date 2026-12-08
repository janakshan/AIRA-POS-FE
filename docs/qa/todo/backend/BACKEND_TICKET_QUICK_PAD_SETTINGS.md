# Backend ticket: Quick Pad display settings as real fields

> **Status 2026-12-07:** **Open.** Not in `pos_backend` 2c0b5e5: `QuickPadLayout` still has only `categoryOrder`, `categoryColors`, `productOrder`.

|              |                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------- |
| Frontend ref | CAT-007, A-315, A-316, A-329, A-415; `packages/api-client/src/real/mappers/catalog.ts` → `toQuickPad` |
| Priority     | Low (works today through a workaround)                                                                |
| Raised       | 2026-12-07                                                                                            |
| Status       | Open                                                                                                  |

## Background

The Quick Pad layout (`GET/PUT /catalog/quick-pad/{locationId}`) has `categoryOrder`, `categoryColors`
and `productOrder` only. The till also needs these display settings, which the frontend keeps inside
the `categoryColors` JSON under reserved keys (BE-GAP):

| Setting                         | Key in `categoryColors` | Values                                    |
| ------------------------------- | ----------------------- | ----------------------------------------- |
| Tile shade (A-315)              | `__tileShade`           | `light` \| `medium` \| `dark`             |
| Colours (A-415, new)            | `__tileColours`         | `bright` \| `colourful` (absent = `soft`) |
| Items per row (A-316)           | `__tileColumns`         | `"2"` … `"8"` (absent = auto)             |
| Tap again adds one more (A-329) | `__tapAddsMore`         | `"1"` (absent = off)                      |
| Per-item colour (A-317)         | `p:<productId>`         | any CSS colour                            |

## Ask

Add real fields to the layout (`tileShade`, `tileColours`, `tileColumns`, `tapAddsMore`,
`productColors`), and keep accepting / returning the reserved keys until the frontend has moved over,
so a till on the old build keeps its settings. When it ships, the frontend changes only the `real/`
adapter and its test.
