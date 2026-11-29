#!/usr/bin/env node
// Import the Vinmeen menu (menu.mjs) into RBP through the API: categories, subcategories and
// products, enabled at one location. Optionally switches off the products of the old Venmean
// import and counts opening stock.
//
//   node scripts/import-menu/import.mjs --api <url> --email <owner> --password <pw> \
//     [--location loc_MAIN] [--only disable-old,categories,products,stock] [--dry-run]
//
// Re-runnable: categories are matched by code (MN-…), products by code MN-<name slug>, and
// updated to match instead of being created twice. A name listed twice in menu.mjs is imported
// once (the first one wins) and reported as a skipped duplicate.

import { parseArgs } from 'node:util';
import { MENU, OLD_PRODUCT_CODE } from './menu.mjs';

const STEPS = ['disable-old', 'categories', 'products', 'stock'];

const { values: args } = parseArgs({
  options: {
    api: { type: 'string', default: process.env.IMPORT_API_URL },
    email: { type: 'string', default: process.env.IMPORT_EMAIL },
    password: { type: 'string', default: process.env.IMPORT_PASSWORD },
    location: { type: 'string', default: 'loc_MAIN' },
    only: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    // stock: products below this many on hand are counted up to it (the POS blocks sales at 0).
    'stock-qty': { type: 'string', default: '1000' },
    'manager-pin': { type: 'string', default: process.env.IMPORT_MANAGER_PIN },
  },
});
const only = args.only ? args.only.split(',').map((s) => s.trim()) : STEPS.slice(0, 3);
for (const s of only) if (!STEPS.includes(s)) fail(`--only: unknown step "${s}" (${STEPS})`);
const DRY = args['dry-run'];
const LOC = args.location;

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

// ─── Menu → flat rows, duplicates removed ──────────────────────────────────────────────────────

const norm = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const productCode = (name) =>
  `MN-${norm(name).toUpperCase().replace(/ /g, '-')}`.replace(/-+/g, '-');

const categories = []; // { code, name, color, parentCode, sortOrder }
const items = []; // { code, name, priceMinor, categoryCode, station, unit, order }
const duplicates = [];
{
  const seen = new Map();
  const addItems = (list, categoryCode, top) => {
    for (const [name, price] of list) {
      const key = norm(name);
      if (seen.has(key)) {
        duplicates.push(`${name} (${categoryCode}) — already under ${seen.get(key)}`);
        continue;
      }
      if (!Number.isInteger(price) || price <= 0) fail(`menu.mjs: bad price for ${name}`);
      seen.set(key, categoryCode);
      items.push({
        code: productCode(name),
        name,
        priceMinor: price * 100,
        categoryCode,
        station: top.station,
        unit: top.unit,
        order: items.length,
      });
    }
  };
  MENU.forEach((c, i) => {
    categories.push({ code: c.code, name: c.name, color: c.color, parentCode: null, sortOrder: i });
    (c.subs ?? []).forEach((s, j) => {
      categories.push({
        code: s.code,
        name: s.name,
        color: c.color,
        parentCode: c.code,
        sortOrder: j,
      });
      addItems(s.items, s.code, c);
    });
    addItems(c.items ?? [], c.code, c);
  });
  const codes = new Set();
  for (const c of [...categories, ...items]) {
    if (codes.has(c.code)) fail(`menu.mjs: code ${c.code} used twice`);
    if (c.code.length > 20 && !c.priceMinor) fail(`menu.mjs: category code ${c.code} > 20 chars`);
    codes.add(c.code);
  }
}

// ─── API client ────────────────────────────────────────────────────────────────────────────────

if (!args.api || !args.email || !args.password) {
  console.log(`Menu: ${categories.length} categories, ${items.length} products.`);
  if (duplicates.length) console.log(`Duplicates skipped:\n  - ${duplicates.join('\n  - ')}`);
  fail('--api, --email and --password are required to import (see the header of this file)');
}
const API = args.api.replace(/\/$/, '');
let token = '';

async function login() {
  const res = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: args.email, password: args.password }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) fail(`login failed (${res.status}): ${JSON.stringify(body)}`);
  token = (body.data ?? body).accessToken;
}

async function call(method, path, body, retried = false) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'x-location-id': LOC,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !retried) {
    await login();
    return call(method, path, body, true);
  }
  // The server limits requests per IP (PIN checks: 20 a minute); wait as long as it says.
  if (res.status === 429) {
    const wait = Number(res.headers.get('retry-after')) || 30;
    console.log(`  … rate limited, waiting ${wait} s`);
    await new Promise((r) => setTimeout(r, wait * 1000));
    return call(method, path, body, retried);
  }
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
  return json?.data !== undefined && !Array.isArray(json) && !json.items ? json.data : json;
}

const get = (p) => call('GET', p);
const rows = (r) => (Array.isArray(r) ? r : (r?.items ?? []));

async function getAllPages(path) {
  const out = [];
  for (let page = 1; ; page++) {
    const r = await get(`${path}${path.includes('?') ? '&' : '?'}page=${page}&pageSize=100`);
    out.push(...rows(r));
    if (Array.isArray(r) || rows(r).length === 0) return out;
    const more = r.hasMore ?? (r.total !== undefined ? out.length < r.total : false);
    if (!more) return out;
  }
}

/** Run fn over items with a few requests in flight. */
async function pool(list, size, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, list.length) }, async () => {
      while (next < list.length) await fn(list[next++]);
    }),
  );
}

const stats = {};
const errors = [];
function count(step, what) {
  stats[step] ??= { created: 0, updated: 0, unchanged: 0, failed: 0 };
  stats[step][what]++;
}

/** Fields in `want` that differ from `have` (shallow). */
function diff(have, want) {
  const out = {};
  for (const [k, v] of Object.entries(want)) if ((have?.[k] ?? null) !== (v ?? null)) out[k] = v;
  return out;
}

async function upsert(step, label, existing, create, update) {
  try {
    if (!existing) {
      if (!DRY) await create();
      count(step, 'created');
      console.log(`  + ${label}`);
    } else {
      const changed = await update();
      count(step, changed ? 'updated' : 'unchanged');
      if (changed) console.log(`  ~ ${label}`);
    }
  } catch (e) {
    count(step, 'failed');
    errors.push(`${step} ${label}: ${e.message}`);
    console.log(`  ✗ ${label}: ${e.message}`);
  }
}

async function categoryIndex() {
  const flat = [];
  const walk = (list) => {
    for (const c of rows(list)) {
      flat.push(c);
      walk(c.children ?? []);
    }
  };
  walk(await get('/catalog/categories'));
  return new Map(flat.map((c) => [String(c.code).toLowerCase(), c]));
}

// ─── Steps ─────────────────────────────────────────────────────────────────────────────────────

/** Switch off the products of the old Venmean import (nothing is deleted). */
async function disableOld() {
  console.log('\nDisable old import');
  const old = (await getAllPages('/catalog/products')).filter((p) =>
    OLD_PRODUCT_CODE.test(String(p.code)),
  );
  await pool(old, 6, async (p) => {
    if (p.isActive === false) return count('disable-old', 'unchanged');
    try {
      if (!DRY) await call('PATCH', `/catalog/products/${p.id}`, { isActive: false });
      count('disable-old', 'updated');
      console.log(`  - ${p.code} ${p.name}`);
    } catch (e) {
      count('disable-old', 'failed');
      errors.push(`disable-old ${p.code}: ${e.message}`);
    }
  });
  // Categories can't be switched off (BE-GAP B14); the POS hides those left without products.
}

async function importCategories() {
  console.log('\nCategories');
  const index = await categoryIndex();
  for (const c of categories) {
    const have = index.get(c.code.toLowerCase());
    const parent = c.parentCode ? index.get(c.parentCode.toLowerCase()) : null;
    if (c.parentCode && !parent && !DRY) {
      errors.push(`category ${c.code}: parent ${c.parentCode} missing`);
      continue;
    }
    const want = {
      name: c.name,
      color: c.color,
      sortOrder: c.sortOrder,
      parentId: parent?.id ?? null,
    };
    await upsert(
      'categories',
      `${c.code} ${c.name}`,
      have,
      async () => {
        const body = { code: c.code, ...want };
        if (!body.parentId) delete body.parentId;
        index.set(c.code.toLowerCase(), await call('POST', '/catalog/categories', body));
      },
      async () => {
        const d = diff(have, want);
        if (Object.keys(d).length === 0) return false;
        if (!DRY) await call('PATCH', `/catalog/categories/${have.id}`, d);
        return true;
      },
    );
  }
}

async function importProducts() {
  console.log('\nProducts');
  const cats = await categoryIndex();
  const products = new Map(
    (await getAllPages('/catalog/products')).map((p) => [String(p.code).toLowerCase(), p]),
  );
  const stationList = rows(await get('/catalog/kitchen-stations').catch(() => []));
  const stationId = (code) =>
    code &&
    (stationList.find((s) => s.code === code && (!s.locationId || s.locationId === LOC))?.id ??
      stationList.find((s) => s.code === code)?.id);
  const locRows = new Map(
    (await getAllPages(`/catalog/locations/${LOC}/products`)).map((r) => [r.productId, r]),
  );

  await pool(items, 6, async (it) => {
    const category = cats.get(it.categoryCode.toLowerCase());
    if (!category && !DRY) {
      count('products', 'failed');
      errors.push(`products ${it.code}: category ${it.categoryCode} not imported yet`);
      return;
    }
    const want = {
      name: it.name,
      categoryId: category?.id,
      basePriceMinor: it.priceMinor,
      stockUnit: it.unit,
      showOnQuickPad: true,
      isActive: true,
    };
    let have = products.get(it.code.toLowerCase());
    await upsert(
      'products',
      `${it.code} ${it.name} — Rs ${it.priceMinor / 100}`,
      have,
      async () => {
        have = await call('POST', '/catalog/products', {
          code: it.code,
          kind: 'ITEM',
          taxMode: 'INCLUSIVE',
          ...want,
        });
      },
      async () => {
        const d = diff(have, want);
        if (Object.keys(d).length === 0) return false;
        if (!DRY) await call('PATCH', `/catalog/products/${have.id}`, d);
        return true;
      },
    );
    if (!have?.id) return;

    // Enable at the location, with its kitchen station and pad order (menu order).
    const station = stationId(it.station);
    const wantLoc = {
      enabled: true,
      isAvailable: true,
      quickPadOrder: it.order,
      ...(station ? { stationId: station } : {}),
    };
    const haveLoc = locRows.get(have.id);
    if (haveLoc && Object.keys(diff(haveLoc, wantLoc)).length === 0) return;
    try {
      if (!DRY) await call('PUT', `/catalog/products/${have.id}/locations/${LOC}`, wantLoc);
      count('product locations', haveLoc ? 'updated' : 'created');
    } catch (e) {
      count('product locations', 'failed');
      errors.push(`product location ${it.code}: ${e.message}`);
    }
  });
}

async function importStock() {
  console.log('\nStock');
  const target = Number(args['stock-qty']);
  if (!(target > 0)) fail('--stock-qty must be a positive number');
  if (!args['manager-pin']) fail('--manager-pin is required for the stock step (inventory.adjust)');
  const ours = (await getAllPages('/catalog/products')).filter((p) =>
    String(p.code).startsWith('MN-'),
  );
  const levels = (await getAllPages('/inventory')).filter((l) => l.locationId === LOC);
  const onHand = new Map(levels.map((l) => [l.productId, Number(l.onHand)]));
  for (const p of ours) {
    const have = onHand.get(p.id) ?? 0;
    if (have >= target) {
      count('stock', 'unchanged');
      continue;
    }
    await upsert('stock', `${p.code} ${p.name} (${have} → ${target})`, null, async () => {
      // Each PIN verification authorises exactly one adjustment.
      const v = await call('POST', '/employee-verifications', {
        pin: args['manager-pin'],
        action: 'inventory.adjust',
      });
      await call('POST', '/inventory/adjustments', {
        productId: p.id,
        locationId: LOC,
        kind: 'COUNT',
        quantity: target,
        reasonCode: 'STOCK_TAKE',
        reasonComment: 'Menu import: opening stock',
        verificationId: v.verificationId,
      });
    });
  }
}

// ─── Run ───────────────────────────────────────────────────────────────────────────────────────

console.log(`Menu import ${DRY ? '(dry run) ' : ''}→ ${API}, location ${LOC}`);
console.log(`Menu: ${categories.length} categories, ${items.length} products.`);
if (duplicates.length) console.log(`Duplicates skipped:\n  - ${duplicates.join('\n  - ')}`);
await login();
const run = {
  'disable-old': disableOld,
  categories: importCategories,
  products: importProducts,
  stock: importStock,
};
for (const step of STEPS) if (only.includes(step)) await run[step]();

console.log('\nSummary', DRY ? '(dry run — nothing written)' : '');
console.table(stats);
if (errors.length) {
  console.log(`\n${errors.length} problem(s):`);
  for (const e of errors) console.log(`  - ${e}`);
  process.exitCode = 1;
}
