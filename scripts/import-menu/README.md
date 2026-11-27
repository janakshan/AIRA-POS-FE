# Menu import

Imports the Vinmeen Restaurant & Bakery menu into RBP through the API: categories,
subcategories and products, enabled at one location with a kitchen station and pad order.
Replaces the old Venmean database import (`scripts/import-venmean`, removed).

The menu lives in `menu.mjs`. It was transcribed from the client's photos of their current iPOS
screen and their printed menu (2026-11-23). Lines marked with a comment are guesses where a
photo cut a name off. Check those with the client.

```bash
pnpm import:menu --api https://aira-pos-fe.janaksan-jana.workers.dev \
  --email owner@pilot.demo --password '…' [--location loc_MAIN] \
  [--only disable-old,categories,products,stock] [--manager-pin 2222] [--dry-run]
```

Steps (default: `disable-old,categories,products`):

| Step          | What it does                                                                         |
| ------------- | ------------------------------------------------------------------------------------ |
| `disable-old` | Sets `isActive: false` on the products from the old import (codes `VM-<n>`)          |
| `categories`  | Creates or updates categories and subcategories (code `MN-…`)                        |
| `products`    | Creates or updates products (code `MN-<NAME-SLUG>`) and enables them at the location |
| `stock`       | Counts each `MN-` product up to `--stock-qty` (default 1000); needs `--manager-pin`  |

**Re-runnable.** Records are matched by code and updated, never duplicated. If a name appears
twice in `menu.mjs`, only the first one is imported and the rest are listed as skipped
duplicates. Nothing is deleted. The backend can't deactivate categories (BE-GAP B14), so the
old `VM-C…`/`VM-S…` categories stay in the catalog. The POS pad hides them once they have no
active products.
