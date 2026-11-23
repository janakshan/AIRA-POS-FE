#!/usr/bin/env node
// Import the old Venmean POS database (SQL Server script, e.g. backup/3011/vm.sql) into RBP via
// the API: categories + subcategories, products, tables, employees (PINs) and login users.
//
//   node scripts/import-venmean/import.mjs --sql <vm.sql> --api <url> --email <owner> \
//     --password <pw> [--location loc_MAIN] [--user-password <pw>] [--only products,tables] [--dry-run]
//
// Re-runnable: every row is matched by a stable key (category/product code VM-…, employee name,
// user email, table name) and updated to match instead of being created twice. Mapping rules
// (name fixes, colours, stations, staff PINs/roles) live in config.mjs.

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  CATEGORY_COLORS,
  CODE_PREFIX,
  DEFAULT_COLOR,
  ITEM_NAME_OVERRIDES,
  PCS_CATEGORIES,
  SHOW_ALL_ON_POS,
  STAFF,
  STATION_BY_CATEGORY,
  TABLE_DEFAULTS,
  USER_EMAIL_DOMAIN,
  WORD_FIXES,
} from './config.mjs';

const STEPS = ['categories', 'products', 'tables', 'employees', 'users', 'stock'];

const { values: args } = parseArgs({
  options: {
    sql: { type: 'string' },
    api: { type: 'string', default: process.env.IMPORT_API_URL },
    email: { type: 'string', default: process.env.IMPORT_EMAIL },
    password: { type: 'string', default: process.env.IMPORT_PASSWORD },
    location: { type: 'string', default: 'loc_MAIN' },
    'user-password': { type: 'string', default: process.env.IMPORT_USER_PASSWORD },
    only: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    // stock: products below this many on hand are counted up to it (the POS blocks sales at 0).
    'stock-qty': { type: 'string', default: '1000' },
    'manager-pin': { type: 'string', default: process.env.IMPORT_MANAGER_PIN },
  },
});
for (const k of ['sql', 'api', 'email', 'password']) {
  if (!args[k]) fail(`--${k} is required (see the header of ${import.meta.filename})`);
}
const only = args.only ? args.only.split(',').map((s) => s.trim()) : STEPS;
for (const s of only) if (!STEPS.includes(s)) fail(`--only: unknown step "${s}" (${STEPS})`);
const DRY = args['dry-run'];
const LOC = args.location;

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

// ─── Read the SQL Server script ────────────────────────────────────────────────────────────────

/** Parse the VALUES list of one INSERT line: N'…' strings, NULL, numbers, CAST(… AS …). */
function splitValues(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    while (s[i] === ' ' || s[i] === ',') i++;
    if (i >= s.length) break;
    if (s[i] === "'" || (s[i] === 'N' && s[i + 1] === "'")) {
      i += s[i] === 'N' ? 2 : 1;
      let buf = '';
      for (; i < s.length; i++) {
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            buf += "'";
            i++;
            continue;
          }
          i++;
          break;
        }
        buf += s[i];
      }
      out.push(buf);
    } else {
      let depth = 0;
      const start = i;
      while (i < s.length && !(s[i] === ',' && depth === 0)) {
        if (s[i] === '(') depth++;
        if (s[i] === ')') depth--;
        i++;
      }
      const tok = s.slice(start, i).trim();
      if (tok === 'NULL') out.push(null);
      else if (tok.startsWith('CAST(')) out.push(tok.match(/^CAST\((.*) AS /)?.[1] ?? tok);
      else out.push(Number.isNaN(Number(tok)) ? tok : Number(tok));
    }
  }
  return out;
}

function readDump(path) {
  const buf = readFileSync(path);
  // SSMS "Generate Scripts" writes UTF-16 LE with a BOM.
  const text =
    buf[0] === 0xff && buf[1] === 0xfe
      ? new TextDecoder('utf-16le').decode(buf)
      : buf.toString('utf8');
  const tables = {};
  const re = /^INSERT \[dbo\]\.\[(\w+)\] \((.*?)\) VALUES \((.*)\)\s*$/;
  for (const line of text.split(/\r?\n/)) {
    const m = re.exec(line);
    if (!m) continue;
    const cols = m[2].split(',').map((c) => c.trim().replace(/^\[|\]$/g, ''));
    const vals = splitValues(m[3]);
    (tables[m[1]] ??= []).push(Object.fromEntries(cols.map((c, i) => [c, vals[i]])));
  }
  return tables;
}

// ─── Clean-up rules ────────────────────────────────────────────────────────────────────────────

function cleanName(raw) {
  let s = String(raw ?? '').trim();
  for (const [re, rep] of WORD_FIXES) s = s.replace(re, rep);
  s = s.replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim();
  // Title-case words that are all lower case ("Vasu valvetti" → "Vasu Valvetti").
  return s.replace(/\b([a-z])([a-z]*)\b/g, (_, a, b) => a.toUpperCase() + b);
}

/** Sri Lankan numbers to E.164; anything that isn't a valid 10-digit local number is dropped. */
function phoneE164(raw) {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (/^0\d{9}$/.test(d)) return `+94${d.slice(1)}`;
  if (/^94\d{9}$/.test(d)) return `+${d}`;
  return undefined;
}

// ─── API client ────────────────────────────────────────────────────────────────────────────────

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
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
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
    // Paged lists report either `total` or `hasMore` (e.g. /inventory).
    const more = r.hasMore ?? (r.total !== undefined ? out.length < r.total : false);
    if (!more) return out;
  }
}

/** Run fn over items with a few requests in flight. */
async function pool(items, size, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

const stats = {};
const errors = [];
function count(step, what) {
  stats[step] ??= { created: 0, updated: 0, unchanged: 0, failed: 0 };
  stats[step][what]++;
}

/** Fields in `want` that differ from `have` (shallow; arrays compared as sorted JSON). */
function diff(have, want) {
  const out = {};
  for (const [k, v] of Object.entries(want)) {
    const norm = (x) => (Array.isArray(x) ? JSON.stringify([...x].sort()) : (x ?? null));
    if (norm(have?.[k]) !== norm(v)) out[k] = v;
  }
  return out;
}

async function upsert(step, label, existing, create, update) {
  try {
    if (!existing) {
      if (!DRY) await create();
      count(step, 'created');
      console.log(`  + ${label}`);
    } else if (update) {
      const changed = await update();
      count(step, changed ? 'updated' : 'unchanged');
      if (changed) console.log(`  ~ ${label}`);
    } else {
      count(step, 'unchanged');
    }
  } catch (e) {
    count(step, 'failed');
    errors.push(`${step} ${label}: ${e.message}`);
    console.log(`  ✗ ${label}: ${e.message}`);
  }
}

// ─── Steps ─────────────────────────────────────────────────────────────────────────────────────

const db = readDump(args.sql);
const need = ['tblCategory', 'tblSubCategory', 'tblItem', 'tblNewQuickPad', 'tblTable', 'tblStaff'];
for (const t of need) if (!db[t]) fail(`${t} not found in ${args.sql}`);
const catCode = (id) => `${CODE_PREFIX}-C${id}`;
const subCode = (id) => `${CODE_PREFIX}-S${id}`;
const itemCode = (id) => `${CODE_PREFIX}-${id}`;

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

async function importCategories() {
  console.log('\nCategories');
  const index = await categoryIndex();
  const sync = async (code, want) => {
    const have = index.get(code.toLowerCase());
    await upsert(
      'categories',
      `${code} ${want.name}`,
      have,
      async () => {
        const body = Object.fromEntries(Object.entries(want).filter(([, v]) => v !== null));
        const created = await call('POST', '/catalog/categories', { code, ...body });
        index.set(code.toLowerCase(), created);
      },
      async () => {
        const d = diff(have, want);
        if (Object.keys(d).length === 0) return false;
        if (!DRY) await call('PATCH', `/catalog/categories/${have.id}`, d);
        return true;
      },
    );
  };
  for (const [i, c] of db.tblCategory.entries()) {
    const color = CATEGORY_COLORS[c.CategoryID] ?? DEFAULT_COLOR;
    await sync(catCode(c.CategoryID), {
      name: cleanName(c.CategoryName),
      color,
      sortOrder: i,
      parentId: null,
    });
  }
  for (const [i, s] of db.tblSubCategory.entries()) {
    const parent = index.get(catCode(s.CategoryID).toLowerCase());
    if (!parent && !DRY) {
      errors.push(`subcategory ${s.SubCategoryName}: parent ${catCode(s.CategoryID)} missing`);
      continue;
    }
    await sync(subCode(s.SubCategoryID), {
      name: cleanName(s.SubCategoryName),
      color: CATEGORY_COLORS[s.CategoryID] ?? DEFAULT_COLOR,
      sortOrder: i,
      parentId: parent?.id ?? `(new ${catCode(s.CategoryID)})`,
    });
  }
}

async function importProducts() {
  console.log('\nProducts');
  const cats = await categoryIndex();
  const subs = new Map(db.tblSubCategory.map((s) => [String(s.SubCategoryID), s]));
  const padOrder = new Map(db.tblNewQuickPad.map((q, i) => [q.item_id, i]));
  const products = new Map(
    (await getAllPages('/catalog/products')).map((p) => [String(p.code).toLowerCase(), p]),
  );
  const stationList = rows(await get('/catalog/kitchen-stations').catch(() => []));
  const stationId = (code) =>
    stationList.find((s) => s.code === code && (!s.locationId || s.locationId === LOC))?.id ??
    stationList.find((s) => s.code === code)?.id;
  const locRows = new Map(
    (await getAllPages(`/catalog/locations/${LOC}/products`)).map((r) => [r.productId, r]),
  );

  await pool(db.tblItem, 6, async (it) => {
    const code = itemCode(it.ItemID);
    const sub = subs.get(String(it.sub_cty_id));
    const catKey =
      sub && sub.CategoryID === it.CategoryID ? subCode(sub.SubCategoryID) : catCode(it.CategoryID);
    const category = cats.get(catKey.toLowerCase());
    const name = ITEM_NAME_OVERRIDES[it.ItemID] ?? cleanName(it.ItemName);
    if (!category && !DRY) {
      count('products', 'failed');
      errors.push(`products ${code} ${name}: category ${catKey} not imported yet`);
      return;
    }
    const barcode = String(it.ItemBarcode ?? '').trim();
    const want = {
      name,
      categoryId: category?.id,
      basePriceMinor: Math.round(Number(it.ItemUnitPrice) * 100),
      stockUnit: PCS_CATEGORIES.has(it.CategoryID) ? 'pcs' : 'portion',
      showOnQuickPad: SHOW_ALL_ON_POS || padOrder.has(it.ItemID),
      isActive: true,
      barcodes: barcode ? [barcode] : [],
    };
    let have = products.get(code.toLowerCase());
    await upsert(
      'products',
      `${code} ${name}`,
      have,
      async () => {
        have = await call('POST', '/catalog/products', {
          code,
          kind: 'ITEM',
          taxMode: 'INCLUSIVE',
          ...want,
        });
      },
      async () => {
        // The API returns barcodes as rows ({ code, position }); compare their codes.
        const barcodes = (have.barcodes ?? []).map((b) => (typeof b === 'string' ? b : b.code));
        const d = diff({ ...have, barcodes }, want);
        if (Object.keys(d).length === 0) return false;
        if (!DRY) await call('PATCH', `/catalog/products/${have.id}`, d);
        return true;
      },
    );
    if (!have?.id) return;

    // Enable at the target location, with its kitchen station and quick-pad order.
    const station = stationId(STATION_BY_CATEGORY[it.CategoryID]);
    const wantLoc = {
      enabled: true,
      isAvailable: true,
      ...(station ? { stationId: station } : {}),
      ...(padOrder.has(it.ItemID) ? { quickPadOrder: padOrder.get(it.ItemID) } : {}),
    };
    const haveLoc = locRows.get(have.id);
    if (haveLoc && Object.keys(diff(haveLoc, wantLoc)).length === 0) return;
    try {
      if (!DRY) await call('PUT', `/catalog/products/${have.id}/locations/${LOC}`, wantLoc);
      count('product locations', haveLoc ? 'updated' : 'created');
    } catch (e) {
      count('product locations', 'failed');
      errors.push(`product location ${code}: ${e.message}`);
    }
  });
}

async function importTables() {
  console.log('\nTables');
  const existing = rows(await get(`/tables?locationId=${LOC}`)).filter(
    (t) => !t.locationId || t.locationId === LOC,
  );
  const byName = new Map(existing.map((t) => [t.name.toLowerCase(), t]));
  for (const t of db.tblTable) {
    const name = String(t.table_name || t.table_no || `T${t.table_id}`).trim();
    await upsert('tables', name, byName.get(name.toLowerCase()), () =>
      call('POST', `/tables/${LOC}`, {
        name,
        area: TABLE_DEFAULTS.area,
        seats: Number(t.table_content) > 0 ? Number(t.table_content) : TABLE_DEFAULTS.seats,
        sortOrder: t.table_id,
      }),
    );
  }
}

async function importEmployees() {
  console.log('\nEmployees');
  const roles = new Map(
    (db.tblStaffCategory ?? []).map((c) => [c.StaffCategoryID, c.StaffCategory]),
  );
  const existing = await getAllPages('/staff/employees');
  const byName = new Map(existing.map((e) => [e.fullName.toLowerCase(), e]));
  for (const s of db.tblStaff) {
    const fullName = cleanName(s.StafName);
    const cfg = STAFF[s.StaffId];
    if (!cfg?.pin) {
      errors.push(`employee ${fullName}: no PIN in config.mjs STAFF[${s.StaffId}] — skipped`);
      continue;
    }
    const phone = phoneE164(s.StaffPhone);
    const have = byName.get(fullName.toLowerCase());
    await upsert(
      'employees',
      fullName,
      have,
      () =>
        call('POST', '/staff/employees', {
          fullName,
          jobTitle: cleanName(roles.get(s.StaffCategoryID) ?? 'Staff'),
          locationIds: [LOC],
          pin: cfg.pin,
          ...(phone ? { phone } : {}),
        }),
      async () => {
        // PINs stay as they are on a re-run; only make sure the employee can work here.
        const locs = (have.locations ?? []).map((l) => l.locationId);
        if (locs.includes(LOC)) return false;
        if (!DRY) await call('PUT', `/staff/employees/${have.id}`, { locationIds: [...locs, LOC] });
        return true;
      },
    );
  }
}

async function importStock() {
  console.log('\nStock');
  const target = Number(args['stock-qty']);
  if (!(target > 0)) fail('--stock-qty must be a positive number');
  if (!args['manager-pin']) fail('--manager-pin is required for the stock step (inventory.adjust)');
  const ours = new Map(
    (await getAllPages('/catalog/products'))
      .filter((p) => String(p.code).startsWith(`${CODE_PREFIX}-`))
      .map((p) => [p.id, p]),
  );
  const levels = (await getAllPages('/inventory')).filter((l) => l.locationId === LOC);
  const onHand = new Map(levels.map((l) => [l.productId, Number(l.onHand)]));
  for (const p of ours.values()) {
    const have = onHand.get(p.id) ?? 0;
    const label = `${p.code} ${p.name} (${have} → ${target})`;
    if (have >= target) {
      count('stock', 'unchanged');
      continue;
    }
    await upsert('stock', label, null, async () => {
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
        reasonComment: 'Venmean import: opening stock',
        verificationId: v.verificationId,
      });
    });
  }
}

async function importUsers() {
  console.log('\nUsers');
  const logins = db.tblLogin ?? [];
  if (logins.length === 0) return;
  if (!args['user-password'] || args['user-password'].length < 8) {
    fail('--user-password (8+ characters) is required to create login users');
  }
  const roles = rows(await get('/settings/roles'));
  const staffById = new Map(db.tblStaff.map((s) => [s.StaffId, s]));
  const existing = new Map(
    rows(await get('/settings/users')).map((u) => [String(u.email).toLowerCase(), u]),
  );
  for (const l of logins) {
    const staff = staffById.get(l.StaffID);
    const username = String(l.UserName).trim();
    const email = `${username.toLowerCase().replace(/[^a-z0-9._-]/g, '')}@${USER_EMAIL_DOMAIN}`;
    const roleCode = STAFF[l.StaffID]?.role ?? 'CASHIER';
    const role = roles.find((r) => r.code === roleCode);
    if (!role) {
      errors.push(`user ${email}: role ${roleCode} not found`);
      continue;
    }
    const status = Number(l.status) === 1 ? 'ACTIVE' : 'INACTIVE';
    const have = existing.get(email);
    await upsert(
      'users',
      `${email} (${roleCode}, ${status})`,
      have,
      async () => {
        const created = await call('POST', '/settings/users', {
          email,
          displayName: cleanName(staff?.StafName ?? username),
          password: args['user-password'],
          roleIds: [role.id],
          locationIds: [LOC],
        });
        if (status === 'INACTIVE') {
          await call('PATCH', `/settings/users/${created.id}`, { status });
        }
      },
      async () => {
        // Keep status and role in step with config.mjs (passwords are never touched).
        const patch = {};
        if (have.status !== status) patch.status = status;
        const roleIds = (have.roles ?? []).map((r) => r.id);
        if (roleIds.length !== 1 || roleIds[0] !== role.id) patch.roleIds = [role.id];
        if (Object.keys(patch).length === 0) return false;
        if (!DRY) await call('PATCH', `/settings/users/${have.id}`, patch);
        return true;
      },
    );
  }
}

// ─── Run ───────────────────────────────────────────────────────────────────────────────────────

const counts = Object.fromEntries(need.map((t) => [t, db[t].length]));
console.log(`Venmean import ${DRY ? '(dry run) ' : ''}→ ${API}, location ${LOC}`);
console.log('Read from dump:', counts);
await login();
const run = {
  categories: importCategories,
  products: importProducts,
  tables: importTables,
  employees: importEmployees,
  users: importUsers,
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
