import {
  DEFAULT_CUSTOMER_DISPLAY,
  PERMISSIONS,
  type BusinessRequest,
  type BusinessSettings,
  type ChargeCode,
  type ChargeSetting,
  type ChargeSettings,
  type ChargeSettingsRequest,
  type DeviceRequest,
  type FeatureSettings,
  type LanguageCode,
  type LanguageRequest,
  type LanguageSettings,
  type LocationPosSettings,
  type LocationRequest,
  type PaymentMethodSetting,
  type PaymentSettingsRequest,
  type PosSettings,
  type PrinterSettings,
  type RoleRequest,
  type SettingsDevice,
  type SettingsLocation,
  type SettingsRole,
  type SettingsUser,
  type SettingsUserListParams,
  type StationRequest,
  type UserCreateRequest,
  type UserRequest,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import type { RealContext } from './context';
import { compact, enc, p, unsupported, type Client, type Row } from './http';
import { splitBusinessExtras } from './mappers/business';
import { toBackendPermissions, toFrontendPermissions } from './permissions';

type Catalog = {
  listCategories: (
    signal?: AbortSignal,
  ) => Promise<{ isActive: boolean; nameTranslations: Record<string, string | undefined> }[]>;
  listAllProducts: (
    q?: object,
    signal?: AbortSignal,
  ) => Promise<{ isActive: boolean; nameTranslations: Record<string, string | undefined> }[]>;
};

const DEFAULT_POS: LocationPosSettings = {
  taxRateBps: 0,
  taxLabel: 'Tax',
  maxDiscountBps: 5000,
  returnWindowDays: 30,
  receiptFooter: 'Thank you!',
};

const CHARGE_CODES: ChargeCode[] = ['SERVICE', 'DELIVERY', 'PACKAGING', 'OTHER'];

/** What a charge looks like before a location sets it up (same as the mock). */
const CHARGE_TEMPLATES: Record<ChargeCode, Omit<ChargeSetting, 'offered'>> = {
  SERVICE: {
    code: 'SERVICE',
    name: 'Service charge',
    mode: 'PERCENT',
    defaultValue: 1000,
    automatic: true,
  },
  DELIVERY: {
    code: 'DELIVERY',
    name: 'Delivery',
    mode: 'FIXED',
    defaultValue: 25000,
    automatic: false,
  },
  PACKAGING: {
    code: 'PACKAGING',
    name: 'Packaging',
    mode: 'FIXED',
    defaultValue: 5000,
    automatic: false,
  },
  OTHER: {
    code: 'OTHER',
    name: 'Other charge',
    mode: 'FIXED',
    defaultValue: null,
    automatic: false,
  },
};

/** Every charge code, set up or not; `offered` = on this location's POS. */
const toChargeSettings = (locationId: string, rows: Row[]): ChargeSettings => ({
  locationId: locationId as ChargeSettings['locationId'],
  charges: CHARGE_CODES.map((code): ChargeSetting => {
    const row = rows.find((r) => r.code === code);
    if (!row) return { ...CHARGE_TEMPLATES[code], offered: false };
    return {
      code,
      name: row.name,
      mode: row.mode,
      defaultValue: row.defaultValue ?? null,
      automatic: !!row.automatic,
      offered: row.offered !== false,
      ...(typeof row.perParcel === 'boolean' ? { perParcel: row.perParcel } : {}),
    };
  }),
});

export function realSettings(client: Client, ctx: RealContext, catalog: Catalog) {
  const posSettings = (locationId: string, signal?: AbortSignal) =>
    client
      .get<PosSettings>(p(`/pos-config/settings/${enc(locationId)}`), { signal })
      .catch(() => null);

  const chargeRows = (locationId: string, signal?: AbortSignal) =>
    client.get<Row[]>(p(`/pos-config/charge-types/${enc(locationId)}`), { signal });

  const savePos = (locationId: string, body: Partial<PosSettings>) =>
    client.put<PosSettings>(
      p(`/pos-config/settings/${enc(locationId)}`),
      compact({
        serviceChargeBps: body.serviceChargeBps,
        taxRateBps: body.taxRateBps,
        taxLabel: body.taxLabel,
        maxDiscountBps: body.maxDiscountBps,
        returnWindowDays: body.returnWindowDays,
        receiptFooter: body.receiptFooter,
        receiptPrinter: body.receiptPrinter,
        // A-328: dine-in must reach the kitchen before payment (server default on).
        kitchenBeforePay: body.kitchenBeforePay,
        // A-405: BLOCK | WARN per location (pos_backend ad66c80; default BLOCK).
        stockAtSale: body.stockAtSale,
        // A-418: open items per location (OFFLINE-05).
        openItemEnabled: body.openItemEnabled,
      }),
    );

  const toBusiness = (t: Row): BusinessSettings => {
    const extras = splitBusinessExtras(t);
    return {
      name: t.name,
      tagline: extras.tagline,
      receiptShowsLocation: extras.receiptShowsLocation,
      logoText: t.logoText ?? '',
      primaryColor: t.primaryColor ?? null,
      phone: t.phone ?? '',
      taxRegNo: t.taxRegNo ?? '',
      timezone: t.timezone,
      currency: t.currency,
      uiMode: t.uiMode ?? 'modern',
      allowStaffUiChoice: !!t.allowStaffUiChoice,
      palette: t.palette ?? 'semantic',
      modernTheme: t.modernTheme ?? 'blue',
      sharedTables: !!t.sharedTables,
      kitchenScreen: extras.kitchenScreen,
      waitTimes: extras.waitTimes,
      customerDisplay: { ...DEFAULT_CUSTOMER_DISPLAY, ...extras.customerDisplay },
      // OFFLINE-01: owner only on the server (audited).
      offlineSelling: t.offlineSelling === true,
      offlineReviewThresholdMinor:
        typeof t.offlineReviewThresholdMinor === 'number' ? t.offlineReviewThresholdMinor : null,
    };
  };

  const listUsersRaw = (signal?: AbortSignal) =>
    client.get<Row[]>(p('/settings/users'), { signal });

  const toUser = (row: Row): SettingsUser => ({
    id: row.id,
    userId: row.userId ?? row.user?.id,
    email: row.email ?? row.user?.email ?? '',
    displayName: row.displayName ?? row.user?.displayName ?? '',
    status: row.status,
    roles: (row.roles ?? []).map((r: Row) => {
      const role = r.role ?? r;
      return { id: role.id, name: role.name };
    }),
    locationIds: (row.locationIds ?? row.locations?.map((l: Row) => l.locationId) ?? []) as never,
    employee: null,
    isYou: row.id === ctx.me?.tenantUser.id,
  });

  const toRole = (row: Row, users: Row[]): SettingsRole => ({
    id: row.id,
    tenantId: row.tenantId,
    code: row.code,
    name: row.name,
    permissions: toFrontendPermissions(row.permissions ?? [], PERMISSIONS),
    ...(row.locked ? { locked: true } : {}),
    userCount: users.filter((u) => (u.roles ?? []).some((r: Row) => (r.role ?? r).id === row.id))
      .length,
  });

  const toDevice = (row: Row): SettingsDevice => ({
    id: row.id,
    tenantId: row.tenantId,
    locationId: row.locationId,
    name: row.name,
    type: row.type,
    isActive: row.isActive,
    uiMode: row.uiMode ?? null,
    // OFFLINE-01: the till's own number series and whether it may sell offline.
    tillCode: row.tillCode ?? null,
    offlineTill: row.offlineTill === true,
    locationName: ctx.me?.locations.find((l) => l.id === row.locationId)?.name ?? '',
    // OFFLINE-10: the code comes back once, when the device is made (shown once, never listed).
    activationCode: row.activationCode ?? '',
    codeExpiresAt: row.activationCode ? (row.activation?.codeExpiresAt ?? null) : null,
    paired: !!(row.paired ?? row.activation?.paired),
  });

  const toLocation = async (
    row: Row,
    users: Row[],
    signal?: AbortSignal,
  ): Promise<SettingsLocation> => {
    const pos = await posSettings(row.id, signal);
    return {
      id: row.id,
      tenantId: row.tenantId,
      code: row.code,
      name: row.name,
      type: row.type,
      address: row.address ?? '',
      isActive: row.isActive,
      pos: pos
        ? {
            taxRateBps: pos.taxRateBps,
            taxLabel: pos.taxLabel,
            maxDiscountBps: pos.maxDiscountBps,
            returnWindowDays: pos.returnWindowDays,
            receiptFooter: pos.receiptFooter,
            kitchenBeforePay: pos.kitchenBeforePay ?? true,
            ...(pos.stockAtSale ? { stockAtSale: pos.stockAtSale } : {}),
            ...(typeof pos.openItemEnabled === 'boolean'
              ? { openItemEnabled: pos.openItemEnabled }
              : {}),
          }
        : DEFAULT_POS,
      serviceChargeBps: pos?.serviceChargeBps ?? 0,
      userCount: users.filter((u) => {
        const ids: string[] = u.locationIds ?? [];
        return ids.length === 0 || ids.includes(row.id);
      }).length,
    };
  };

  const locationBody = (body: LocationRequest) =>
    compact({
      code: body.code,
      name: body.name,
      type: body.type,
      address: body.address,
      isActive: body.isActive,
    });

  const roleCode = (name: string) =>
    name
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'ROLE';

  const printers = async (locationId: string, signal?: AbortSignal): Promise<PrinterSettings> => {
    const [pos, stations] = await Promise.all([
      posSettings(locationId, signal),
      client.get<Row[]>(p('/catalog/kitchen-stations'), { query: { locationId }, signal }),
    ]);
    return {
      locationId: locationId as never,
      receiptPrinter: pos?.receiptPrinter ?? 'Receipt Printer',
      // BE-GAP: no per-station product count.
      stations: stations.map((s) => ({
        id: s.id,
        locationId: s.locationId,
        code: s.code,
        name: s.name,
        printerName: s.printerName,
        productCount: 0,
      })),
    };
  };

  const languages = async (signal?: AbortSignal): Promise<LanguageSettings> => {
    const [business, products, categories] = await Promise.all([
      client.get<Row>(p('/settings/business'), { signal }),
      catalog.listAllProducts({}, signal),
      catalog.listCategories(signal),
    ]);
    const langs: LanguageCode[] = business.languages ?? ctx.me?.tenant.languages ?? ['en'];
    const activeProducts = products.filter((x) => x.isActive);
    const activeCategories = categories.filter((x) => x.isActive);
    return {
      defaultLanguage: business.defaultLanguage ?? 'en',
      languages: langs,
      coverage: (['ta', 'si'] as const)
        .filter((l) => langs.includes(l))
        .map((language) => ({
          language,
          products: activeProducts.length,
          productsTranslated: activeProducts.filter((x) => x.nameTranslations?.[language]).length,
          categories: activeCategories.length,
          categoriesTranslated: activeCategories.filter((x) => x.nameTranslations?.[language])
            .length,
        })),
    };
  };

  const settings: RbpApi['settings'] = {
    business: {
      get: async (signal?: AbortSignal) =>
        toBusiness(await client.get<Row>(p('/settings/business'), { signal })),
      save: async (body: BusinessRequest) =>
        toBusiness(
          await client.patch<Row>(
            p('/settings/business'),
            compact({
              name: body.name,
              phone: body.phone,
              taxRegNo: body.taxRegNo,
              logoText: body.logoText,
              primaryColor: body.primaryColor ?? undefined,
              uiMode: body.uiMode,
              allowStaffUiChoice: body.allowStaffUiChoice,
              palette: body.palette,
              modernTheme: body.modernTheme,
              sharedTables: body.sharedTables,
              // An empty tagline clears it on the server.
              tagline: body.tagline.trim(),
              receiptShowsLocation: body.receiptShowsLocation,
              // Kitchen screen and wait times are real fields since backend 2c0b5e5 (A-389, A-390).
              kitchenScreen: body.kitchenScreen,
              waitTimes: body.waitTimes,
              // The server replaces the whole JSON: sending it without the old `__` keys cleans them up.
              customerDisplay: body.customerDisplay,
              // The server checks for the owner only when the value changes.
              offlineSelling: body.offlineSelling,
              // null clears it; the server checks for the owner only when it changes.
              offlineReviewThresholdMinor: body.offlineReviewThresholdMinor,
            }),
          ),
        ),
    },
    devices: {
      list: async (signal?: AbortSignal) =>
        (await client.get<Row[]>(p('/settings/devices'), { signal })).map(toDevice),
      // BE-GAP: the create body takes name, type, location and screen style only; the till
      // code, "Offline till" and a device made inactive follow as an edit
      // (FRONTEND_TICKET_OFFLINE_14). If that edit is refused (TILL_CODE_TAKEN), the device is
      // saved without them and the error says why: the owner fixes it with Edit.
      create: async (body: DeviceRequest) => {
        const created = await client.post<Row>(
          p('/settings/devices'),
          compact({
            name: body.name,
            type: body.type,
            locationId: body.locationId,
            uiMode: body.uiMode ?? undefined,
          }),
        );
        const tillFields = !!body.tillCode || body.offlineTill === true || body.isActive === false;
        if (!tillFields) return toDevice(created);
        const id = String(created.id);
        await client.patch(
          p(`/settings/devices/${enc(id)}`),
          compact({
            isActive: body.isActive,
            tillCode: body.tillCode,
            offlineTill: body.offlineTill,
          }),
        );
        const all = await client.get<Row[]>(p('/settings/devices'));
        return toDevice(all.find((d) => d.id === id) ?? created);
      },
      update: async (id: string, body: DeviceRequest) => {
        await client.patch(
          p(`/settings/devices/${enc(id)}`),
          // null = back to the shop's screen style: sent as null, not dropped (omitted = unchanged).
          compact({
            name: body.name,
            isActive: body.isActive,
            uiMode: body.uiMode,
            tillCode: body.tillCode,
            offlineTill: body.offlineTill,
          }),
        );
        const all = await client.get<Row[]>(p('/settings/devices'));
        return toDevice(all.find((d) => d.id === id));
      },
      // OFFLINE-10: a new single-use code, valid 10 minutes ("Pair this till").
      newCode: async (id: string) => {
        const res = await client.post<Row>(p(`/settings/devices/${enc(id)}/pairing-code`));
        const all = await client.get<Row[]>(p('/settings/devices'));
        return {
          ...toDevice(all.find((d) => d.id === id)),
          activationCode: String(res.code ?? ''),
          codeExpiresAt: res.expiresAt ?? null,
        };
      },
    },
    payments: {
      get: async (signal?: AbortSignal) =>
        (await client.get<Row[]>(p('/pos-config/payment-methods'), { signal })).map(
          (m): PaymentMethodSetting => ({ method: m.method, enabled: m.enabled }),
        ),
      save: async (body: PaymentSettingsRequest) => {
        for (const m of body.methods) {
          await client.put(p('/pos-config/payment-methods'), {
            method: m.method,
            enabled: m.enabled,
          });
        }
        return settings.payments.get();
      },
    },
    printers: {
      get: printers,
      save: async (locationId: string, body: { receiptPrinter: string }) => {
        await savePos(locationId, { receiptPrinter: body.receiptPrinter });
        return printers(locationId);
      },
    },
    stations: {
      create: async (body: StationRequest) => {
        const row = await client.post<Row>(
          p('/catalog/kitchen-stations'),
          {
            code: body.code,
            name: body.name,
            printerName: body.printerName,
          },
          { query: { locationId: body.locationId } },
        );
        return { ...row, productCount: 0 };
      },
      update: async (id: string, body: StationRequest) => {
        const row = await client.patch<Row>(p(`/catalog/kitchen-stations/${enc(id)}`), {
          code: body.code,
          name: body.name,
          printerName: body.printerName,
        });
        return { ...row, productCount: 0 };
      },
      remove: async () => unsupported('Deleting a station'),
    },
    languages: {
      get: languages,
      save: async (body: LanguageRequest) => {
        await client.patch(p('/settings/business'), {
          languages: body.languages,
          defaultLanguage: body.defaultLanguage,
        });
        return languages();
      },
    },
    features: {
      get: async (signal?: AbortSignal): Promise<FeatureSettings> => {
        const rows = await client.get<Row[]>(p('/settings/features'), { signal });
        const me = ctx.me;
        const used = {
          locations: me?.locations.length ?? 0,
          devices: 0,
          users: 0,
        };
        return {
          status: me?.tenant.status ?? 'ACTIVE',
          features: rows.map((r) => ({ code: r.feature ?? r.code, enabled: !!r.enabled })),
          limits: (Object.keys(used) as (keyof typeof used)[]).map((code) => ({
            code,
            used: used[code],
            max: me?.limits[code] ?? null,
          })),
        };
      },
    },
    // SET-007 on GET/PUT /pos-config/charge-types/{locationId}[/{code}].
    charges: {
      get: async (locationId: string, signal?: AbortSignal) =>
        toChargeSettings(locationId, await chargeRows(locationId, signal)),
      save: async (locationId: string, body: ChargeSettingsRequest) => {
        const rows = await chargeRows(locationId);
        for (const c of body.charges) {
          // A code the location never set up and still doesn't offer isn't created.
          if (!c.offered && !rows.some((r) => r.code === c.code)) continue;
          // The PUT needs the whole row, not just `offered`.
          await client.put(
            p(`/pos-config/charge-types/${enc(locationId)}/${enc(c.code)}`),
            compact({
              code: c.code,
              name: c.name,
              mode: c.mode,
              defaultValue: c.defaultValue ?? undefined,
              automatic: c.automatic,
              offered: c.offered,
              position: CHARGE_CODES.indexOf(c.code),
              // A-407: only once the server returns it (it refuses unknown fields).
              perParcel: c.code === 'PACKAGING' ? c.perParcel : undefined,
            }),
          );
        }
        // One source for the automatic service rate that order totals use (A-206).
        const service = body.charges.find((c) => c.code === 'SERVICE');
        await savePos(locationId, {
          serviceChargeBps: service?.offered && service.automatic ? (service.defaultValue ?? 0) : 0,
        });
        return toChargeSettings(locationId, await chargeRows(locationId));
      },
    },
    locations: {
      list: async (signal?: AbortSignal) => {
        const [rows, users] = await Promise.all([
          client.get<Row[]>(p('/settings/locations'), { signal }),
          listUsersRaw(signal),
        ]);
        return Promise.all(rows.map((r) => toLocation(r, users, signal)));
      },
      create: async (body: LocationRequest) => {
        const row = await client.post<Row>(p('/settings/locations'), locationBody(body));
        await savePos(row.id, body.pos);
        return toLocation(row, await listUsersRaw());
      },
      update: async (id: string, body: LocationRequest) => {
        const row = await client.patch<Row>(
          p(`/settings/locations/${enc(id)}`),
          locationBody(body),
        );
        await savePos(id, body.pos);
        return toLocation(row, await listUsersRaw());
      },
    },
    users: {
      list: async (params: SettingsUserListParams = {}, signal?: AbortSignal) => {
        const search = params.search?.toLowerCase();
        return (await listUsersRaw(signal)).map(toUser).filter((u) => {
          if (params.status && u.status !== params.status) return false;
          if (search && !`${u.displayName} ${u.email}`.toLowerCase().includes(search)) return false;
          return true;
        });
      },
      create: async (body: UserCreateRequest) => {
        const row = await client.post<Row>(
          p('/settings/users'),
          compact({
            email: body.email,
            displayName: body.displayName,
            password: body.password,
            roleIds: body.roleIds,
            locationIds: body.locationIds,
          }),
        );
        const all = (await listUsersRaw()).map(toUser);
        return all.find((u) => u.id === row.id) ?? toUser(row);
      },
      update: async (id: string, body: UserRequest) => {
        await client.patch(
          p(`/settings/users/${enc(id)}`),
          compact({
            displayName: body.displayName,
            status: body.status,
            roleIds: body.roleIds,
            locationIds: body.locationIds,
          }),
        );
        const all = (await listUsersRaw()).map(toUser);
        return all.find((u) => u.id === id) ?? unsupported('Reading the user');
      },
      // The backend sets passwords through the user update.
      resetPassword: async (id: string, body: { password: string }) => {
        await client.patch(p(`/settings/users/${enc(id)}`), { password: body.password });
        return undefined;
      },
    },
    roles: {
      list: async (signal?: AbortSignal) => {
        const [rows, users] = await Promise.all([
          client.get<Row[]>(p('/settings/roles'), { signal }),
          listUsersRaw(signal),
        ]);
        return rows.map((r) => toRole(r, users));
      },
      create: async (body: RoleRequest) =>
        toRole(
          await client.post<Row>(p('/settings/roles'), {
            name: body.name,
            code: roleCode(body.name),
            permissions: toBackendPermissions(body.permissions, PERMISSIONS),
          }),
          await listUsersRaw(),
        ),
      update: async (id: string, body: RoleRequest) => {
        const current = (await client.get<Row[]>(p('/settings/roles'))).find((r) => r.id === id);
        return toRole(
          await client.patch<Row>(p(`/settings/roles/${enc(id)}`), {
            name: body.name,
            permissions: toBackendPermissions(body.permissions, PERMISSIONS, current?.permissions),
          }),
          await listUsersRaw(),
        );
      },
      remove: async () => unsupported('Deleting a role'),
    },
  };

  return { settings };
}
