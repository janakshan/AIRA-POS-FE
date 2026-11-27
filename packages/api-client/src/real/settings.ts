import {
  DEFAULT_CUSTOMER_DISPLAY,
  PERMISSIONS,
  type BusinessRequest,
  type BusinessSettings,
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

export function realSettings(client: Client, ctx: RealContext, catalog: Catalog) {
  const posSettings = (locationId: string, signal?: AbortSignal) =>
    client
      .get<PosSettings>(p(`/pos-config/settings/${enc(locationId)}`), { signal })
      .catch(() => null);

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
      customerDisplay: { ...DEFAULT_CUSTOMER_DISPLAY, ...extras.customerDisplay },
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
    locationName: ctx.me?.locations.find((l) => l.id === row.locationId)?.name ?? '',
    activationCode: row.activation?.code ?? '',
    paired: !!row.activation?.paired,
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
              customerDisplay: body.customerDisplay,
            }),
          ),
        ),
    },
    devices: {
      list: async (signal?: AbortSignal) =>
        (await client.get<Row[]>(p('/settings/devices'), { signal })).map(toDevice),
      create: async (body: DeviceRequest) =>
        toDevice(
          await client.post<Row>(
            p('/settings/devices'),
            compact({
              name: body.name,
              type: body.type,
              locationId: body.locationId,
              uiMode: body.uiMode ?? undefined,
            }),
          ),
        ),
      update: async (id: string, body: DeviceRequest) => {
        await client.patch(
          p(`/settings/devices/${enc(id)}`),
          compact({ name: body.name, isActive: body.isActive, uiMode: body.uiMode ?? undefined }),
        );
        const all = await client.get<Row[]>(p('/settings/devices'));
        return toDevice(all.find((d) => d.id === id));
      },
      newCode: async () => unsupported('New pairing codes'),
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
    // BE-GAP B3/B13: charge settings exist but charges can't be put on an order yet.
    charges: {
      get: async () => unsupported('Charge settings'),
      save: async () => unsupported('Charge settings'),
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
