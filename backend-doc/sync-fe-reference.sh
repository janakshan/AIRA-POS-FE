#!/usr/bin/env bash
# Copies the FE source the backend spec quotes into backend-doc/fe-reference and
# backend-doc/phase-1/fe-reference, so the spec folders work without the FE repo.
# Re-run whenever the FE contract changes: ./backend-doc/sync-fe-reference.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DOC="$ROOT/backend-doc"

build() {
  local out="$1"
  rm -rf "$out/types" "$out/validation" "$out/utils" "$out/api-client" "$out/mocks" "$out/ASSUMPTIONS.md"
  mkdir -p "$out/types" "$out/validation" "$out/utils" "$out/api-client" "$out/mocks"

  # Shared API types (@rbp/types) and request schemas (@rbp/validation, zod).
  cp "$ROOT"/packages/types/src/*.ts "$out/types/"
  cp "$ROOT"/packages/validation/src/*.ts "$out/validation/"

  # Shared logic the backend must reproduce exactly (money, totals, phone, ids, dates).
  # cn.ts is UI-only (Tailwind) and left out.
  for f in dates ids money pos-totals phone; do
    cp "$ROOT/packages/utils/src/$f.ts" "$out/utils/"
    [ -f "$ROOT/packages/utils/src/$f.test.ts" ] && cp "$ROOT/packages/utils/src/$f.test.ts" "$out/utils/"
  done
  printf "export * from './dates';\nexport * from './ids';\nexport * from './money';\nexport * from './pos-totals';\nexport * from './phone';\n" > "$out/utils/index.ts"

  # Every call the FE makes (paths, methods, bodies) and how it reads errors.
  cp "$ROOT"/packages/api-client/src/{endpoints,client,errors,query-keys,index}.ts "$out/api-client/"

  # The in-browser mock backend: the behaviour reference the spec was written from.
  cp -R "$ROOT"/apps/web/src/mocks/. "$out/mocks/"

  # Numbered business decisions (A-xxx) referenced throughout the spec.
  cp "$ROOT/docs/ASSUMPTIONS.md" "$out/ASSUMPTIONS.md"
}

build "$DOC/fe-reference"
build "$DOC/phase-1/fe-reference"
cp "$DOC/fe-reference/README.md" "$DOC/phase-1/fe-reference/README.md"
echo "Synced FE reference into backend-doc/fe-reference and backend-doc/phase-1/fe-reference"
