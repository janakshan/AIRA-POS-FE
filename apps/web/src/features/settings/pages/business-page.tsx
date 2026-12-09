import { isApiError } from '@rbp/api-client';
import {
  type BusinessSettings,
  type CustomerDisplayOptions,
  DEFAULT_WAIT_TIMES,
  type WaitTimes,
} from '@rbp/types';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ColorSwatchPicker,
  Input,
  MoneyInput,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Switch,
  toast,
} from '@rbp/ui';
import { cn } from '@rbp/utils';
import { businessSchema, toFieldErrors } from '@rbp/validation';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QueryError } from '@/components/query-error';
import { Screen } from '@/components/screen';
import { NeedsApi } from '@/components/needs-api';
import { useUnsavedChangesGuard } from '@/components/unsaved-changes-guard';
import { useErrorMessage } from '@/components/use-error-message';
import { useMe } from '@/features/auth/api/queries';
import { useMyLocations } from '@/features/inventory/lib/use-locations';
import { ModernThemePicker } from '@/features/ui-mode/modern-theme-picker';
import { PalettePicker } from '@/features/ui-mode/palette-picker';
import { UiModePicker } from '@/features/ui-mode/ui-mode-picker';
import { PageBreadcrumbs } from '@/navigation/page-breadcrumbs';
import { useAccess } from '@/features/auth/hooks/use-access';
import { useTenantCurrency } from '@/features/catalog/lib/currency';
import { useBusinessSettings, useSaveBusiness } from '../api/queries';

const TIMEZONES = ['Asia/Colombo', 'Asia/Kolkata', 'Asia/Dubai', 'UTC'];
const DEFAULT_SWATCH = 'oklch(0.55 0.15 265)';
const DISPLAY_OPTIONS: (keyof CustomerDisplayOptions)[] = [
  'showItems',
  'showBreakdown',
  'showCashChange',
  'showSlides',
  'showQr',
];

/**
 * SET-001 Business: name, logo letters, brand colour, receipt header details, time zone, screen
 * style and whether a table can hold several bills.
 */
export function BusinessPage() {
  const { t } = useTranslation('settings');
  const business = useBusinessSettings();
  return (
    <Screen id="SET-001" title={t('business.title')} className="space-y-section">
      <PageHeader
        eyebrow={<PageBreadcrumbs />}
        title={t('business.title')}
        description={t('business.hint')}
      />
      {business.isError ? (
        <Card>
          <QueryError error={business.error} onRetry={() => void business.refetch()} />
        </Card>
      ) : !business.data ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <BusinessForm initial={business.data} />
      )}
    </Screen>
  );
}

function BusinessForm({ initial }: { initial: BusinessSettings }) {
  const { t } = useTranslation('settings');
  const errorMessage = useErrorMessage();
  const save = useSaveBusiness();
  const { current } = useMyLocations();
  const { hasFeature } = useAccess();
  const ids = {
    name: useId(),
    logo: useId(),
    tagline: useId(),
    phone: useId(),
    tax: useId(),
    tz: useId(),
  };
  // Only the owner may change offline selling and its threshold (the server says OWNER_ONLY).
  const isOwner = useMe().data?.roles.some((r) => r.code === 'OWNER') ?? false;
  const [saved, setSaved] = useState(initial);
  const [name, setName] = useState(initial.name);
  const [logoText, setLogoText] = useState(initial.logoText);
  const [primaryColor, setPrimaryColor] = useState<string | null>(initial.primaryColor);
  const [tagline, setTagline] = useState(initial.tagline);
  const [receiptShowsLocation, setReceiptShowsLocation] = useState(initial.receiptShowsLocation);
  const [phone, setPhone] = useState(initial.phone);
  const [taxRegNo, setTaxRegNo] = useState(initial.taxRegNo);
  const [timezone, setTimezone] = useState(initial.timezone);
  const [uiMode, setUiMode] = useState(initial.uiMode);
  const [allowStaffUiChoice, setAllowStaffUiChoice] = useState(initial.allowStaffUiChoice);
  const [palette, setPalette] = useState(initial.palette);
  const [modernTheme, setModernTheme] = useState(initial.modernTheme);
  const [sharedTables, setSharedTables] = useState(initial.sharedTables);
  const [kitchenScreen, setKitchenScreen] = useState(initial.kitchenScreen);
  const [offlineSelling, setOfflineSelling] = useState(initial.offlineSelling ?? false);
  const [reviewThreshold, setReviewThreshold] = useState<number | null>(
    initial.offlineReviewThresholdMinor ?? null,
  );
  const { currency, symbol } = useTenantCurrency();
  const [waitTimes, setWaitTimes] = useState(initial.waitTimes);
  const [customerDisplay, setCustomerDisplay] = useState(initial.customerDisplay);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const body = {
    name,
    logoText,
    primaryColor,
    tagline,
    receiptShowsLocation,
    phone,
    taxRegNo,
    timezone,
    uiMode,
    allowStaffUiChoice,
    palette,
    modernTheme,
    sharedTables,
    kitchenScreen,
    offlineSelling,
    offlineReviewThresholdMinor: reviewThreshold,
    waitTimes,
    customerDisplay,
  };
  const dirty =
    (Object.keys(body) as (keyof typeof body)[]).some(
      (k) =>
        k !== 'customerDisplay' &&
        k !== 'waitTimes' &&
        body[k] !==
          (k === 'offlineSelling'
            ? (saved.offlineSelling ?? false)
            : k === 'offlineReviewThresholdMinor'
              ? (saved.offlineReviewThresholdMinor ?? null)
              : saved[k]),
    ) ||
    JSON.stringify(waitTimes) !== JSON.stringify(saved.waitTimes) ||
    (['enabled', ...DISPLAY_OPTIONS] as const).some(
      (k) => customerDisplay[k] !== saved.customerDisplay[k],
    );
  const guard = useUnsavedChangesGuard(dirty && !save.isPending);

  const submit = () => {
    const parsed = businessSchema.safeParse(body);
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    save.mutate(parsed.data, {
      onSuccess: (next) => {
        setSaved(next);
        setLogoText(next.logoText);
        toast.success(t('business.saved'));
      },
      onError: (e) => {
        const fe = isApiError(e) ? e.details?.fieldErrors : undefined;
        if (fe && typeof fe === 'object')
          setErrors(serverFieldErrors(fe as Record<string, unknown>));
        toast.error(errorMessage(e));
      },
    });
  };

  const field = (id: string, key: string, label: string, control: ReactNode, hint?: string) => (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {control}
      {errors[key] ? (
        <p className="text-xs text-status-danger-fg" role="alert">
          {t(`common:${errors[key]}`)}
        </p>
      ) : (
        hint && <p className="text-xs text-muted-foreground">{hint}</p>
      )}
    </div>
  );

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <Card>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {field(
            ids.name,
            'name',
            t('business.name'),
            <Input
              id={ids.name}
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
            />,
          )}
          {field(
            ids.logo,
            'logoText',
            t('business.logoText'),
            <Input
              id={ids.logo}
              value={logoText}
              maxLength={3}
              className="uppercase"
              onChange={(e) => setLogoText(e.target.value)}
            />,
            t('business.logoTextHint'),
          )}
          {field(
            ids.tagline,
            'tagline',
            t('business.tagline'),
            <Input
              id={ids.tagline}
              value={tagline}
              maxLength={60}
              onChange={(e) => setTagline(e.target.value)}
            />,
            t('business.taglineHint'),
          )}
          <label className="flex items-start gap-3 self-center text-sm pointer-coarse:min-h-11">
            <Switch
              checked={receiptShowsLocation}
              onCheckedChange={setReceiptShowsLocation}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium">{t('business.receiptShowsLocation')}</span>
              <span className="block text-muted-foreground">
                {t('business.receiptShowsLocationHint')}
              </span>
            </span>
          </label>
          {field(
            ids.phone,
            'phone',
            t('business.phone'),
            <Input
              id={ids.phone}
              type="tel"
              value={phone}
              maxLength={30}
              onChange={(e) => setPhone(e.target.value)}
            />,
            t('business.receiptHint'),
          )}
          {field(
            ids.tax,
            'taxRegNo',
            t('business.taxRegNo'),
            <Input
              id={ids.tax}
              value={taxRegNo}
              maxLength={30}
              onChange={(e) => setTaxRegNo(e.target.value)}
            />,
            t('business.receiptHint'),
          )}
          {field(
            ids.tz,
            'timezone',
            t('business.timezone'),
            <Select value={timezone} onValueChange={setTimezone}>
              <SelectTrigger id={ids.tz} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[...new Set([...TIMEZONES, timezone])].map((tz) => (
                  <SelectItem key={tz} value={tz}>
                    {t(`timezones.${tz}`, { defaultValue: tz })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>,
          )}
          <div className="space-y-1.5">
            <p className="text-sm font-medium">{t('business.currency')}</p>
            <p className="flex min-h-10 items-center font-mono text-sm">{initial.currency}</p>
            <p className="text-xs text-muted-foreground">{t('business.currencyHint')}</p>
          </div>
          <fieldset className="space-y-3 sm:col-span-2">
            <legend className="w-full border-t pt-4 text-sm font-medium">
              {t('business.appearance')}
            </legend>
            <p className="text-xs text-muted-foreground">{t('business.appearanceHint')}</p>
            <UiModePicker
              label={t('business.appearance')}
              value={uiMode}
              onChange={(v) => v !== 'inherit' && setUiMode(v)}
            />
            <label className="flex items-start gap-3 text-sm pointer-coarse:min-h-11">
              <Switch
                checked={allowStaffUiChoice}
                onCheckedChange={setAllowStaffUiChoice}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">{t('business.allowStaffUiChoice')}</span>
                <span className="block text-muted-foreground">
                  {t('business.allowStaffUiChoiceHint')}
                </span>
              </span>
            </label>
          </fieldset>
          {uiMode === 'modern' ? (
            <fieldset className="space-y-3 sm:col-span-2">
              <legend className="w-full border-t pt-4 text-sm font-medium">
                {t('business.modernColours')}
              </legend>
              <p className="text-xs text-muted-foreground">{t('business.modernColoursHint')}</p>
              <ModernThemePicker
                label={t('business.modernColours')}
                value={primaryColor !== null ? 'custom' : modernTheme}
                customColor={primaryColor ?? DEFAULT_SWATCH}
                onChange={(v) => {
                  if (v === 'custom') {
                    // A brand colour sits on the default theme's side menu and highlights.
                    setModernTheme('blue');
                    setPrimaryColor((c) => c ?? DEFAULT_SWATCH);
                  } else {
                    setModernTheme(v);
                    setPrimaryColor(null);
                  }
                }}
              />
              {primaryColor !== null && (
                <ColorSwatchPicker
                  value={primaryColor}
                  onChange={setPrimaryColor}
                  label={t('business.customColor')}
                  customLabel={t('business.customColor')}
                />
              )}
            </fieldset>
          ) : (
            <fieldset className="space-y-3 sm:col-span-2">
              <legend className="w-full border-t pt-4 text-sm font-medium">
                {t('business.palette')}
              </legend>
              <p className="text-xs text-muted-foreground">{t('business.paletteHint')}</p>
              <PalettePicker label={t('business.palette')} value={palette} onChange={setPalette} />
            </fieldset>
          )}
          {(hasFeature('TABLE_MANAGEMENT') || hasFeature('KOT')) && (
            <fieldset className="space-y-3 sm:col-span-2">
              <legend className="w-full border-t pt-4 text-sm font-medium">
                {t('business.restaurant')}
              </legend>
              {hasFeature('TABLE_MANAGEMENT') && (
                <label className="flex items-start gap-3 text-sm pointer-coarse:min-h-11">
                  <Switch
                    checked={sharedTables}
                    onCheckedChange={setSharedTables}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="font-medium">{t('business.sharedTables')}</span>
                    <span className="block text-muted-foreground">
                      {t('business.sharedTablesHint')}
                    </span>
                  </span>
                </label>
              )}
              {hasFeature('KOT') && (
                <label className="flex items-start gap-3 text-sm pointer-coarse:min-h-11">
                  <Switch
                    checked={kitchenScreen}
                    onCheckedChange={setKitchenScreen}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="font-medium">{t('business.kitchenScreen')}</span>
                    <span className="block text-muted-foreground">
                      {t(
                        kitchenScreen
                          ? 'business.kitchenScreenOnHint'
                          : 'business.kitchenScreenOffHint',
                      )}
                    </span>
                  </span>
                </label>
              )}
            </fieldset>
          )}
          {hasFeature('POS_RETAIL') && (
            <fieldset className="space-y-3 sm:col-span-2">
              <legend className="w-full border-t pt-4 text-sm font-medium">
                {t('business.offline.title')}
              </legend>
              <label className="flex items-start gap-3 text-sm pointer-coarse:min-h-11">
                <NeedsApi capability="offlineSelling">
                  <Switch
                    checked={offlineSelling}
                    onCheckedChange={setOfflineSelling}
                    disabled={!isOwner}
                    className="mt-0.5"
                  />
                </NeedsApi>
                <span>
                  <span className="font-medium">{t('business.offline.label')}</span>
                  <span className="block text-muted-foreground">{t('business.offline.hint')}</span>
                  {!isOwner && (
                    <span className="block text-muted-foreground">
                      {t('business.offline.ownerOnly')}
                    </span>
                  )}
                </span>
              </label>
              {offlineSelling && (
                <div className="max-w-xs space-y-1 ps-12">
                  <label htmlFor="offline-threshold" className="text-sm font-medium">
                    {t('business.offline.threshold')}
                  </label>
                  <MoneyInput
                    id="offline-threshold"
                    value={reviewThreshold === null ? null : { amount: reviewThreshold, currency }}
                    onChange={(m) => setReviewThreshold(m?.amount ?? null)}
                    disabled={!isOwner}
                    currency={currency}
                    symbol={symbol}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t('business.offline.thresholdHint')}
                  </p>
                </div>
              )}
            </fieldset>
          )}
          {hasFeature('POS_RETAIL') && (
            <WaitTimesFields
              value={waitTimes}
              onChange={setWaitTimes}
              errors={errors}
              kitchenScreen={kitchenScreen && hasFeature('KOT')}
            />
          )}
          <fieldset className="space-y-3 sm:col-span-2">
            <legend className="w-full border-t pt-4 text-sm font-medium">
              {t('business.customerDisplay.title')}
            </legend>
            <p className="text-xs text-muted-foreground">{t('business.customerDisplay.hint')}</p>
            <label className="flex items-start gap-3 text-sm pointer-coarse:min-h-11">
              <Switch
                checked={customerDisplay.enabled}
                onCheckedChange={(enabled) => setCustomerDisplay((c) => ({ ...c, enabled }))}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">{t('business.customerDisplay.enabled')}</span>
                <span className="block text-muted-foreground">
                  {t('business.customerDisplay.enabledHint')}
                </span>
              </span>
            </label>
            {customerDisplay.enabled &&
              DISPLAY_OPTIONS.map((key) => (
                <label
                  key={key}
                  className="ml-6 flex items-start gap-3 text-sm pointer-coarse:min-h-11"
                >
                  <Switch
                    checked={customerDisplay[key]}
                    onCheckedChange={(on) => setCustomerDisplay((c) => ({ ...c, [key]: on }))}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="font-medium">{t(`business.customerDisplay.${key}`)}</span>
                    <span className="block text-muted-foreground">
                      {t(`business.customerDisplay.${key}Hint`)}
                    </span>
                  </span>
                </label>
              ))}
          </fieldset>
          <div className="flex justify-end sm:col-span-2">
            <Button size="pos" loading={save.isPending} disabled={!dirty} onClick={submit}>
              {t('save')}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card aria-label={t('business.preview')} role="region">
        <CardHeader>
          <CardTitle className="text-base">{t('business.preview')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-2.5 rounded-lg bg-sidebar p-3 text-sidebar-accent-foreground">
            <span
              className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground"
              style={primaryColor ? { backgroundColor: primaryColor } : undefined}
            >
              {logoText.toUpperCase() || '?'}
            </span>
            <span className="truncate text-sm font-semibold">{name}</span>
          </div>
          <div className="rounded-md border border-dashed bg-white p-3 text-center font-mono text-xs text-neutral-900">
            <p className="sr-only">{t('business.receiptPreview')}</p>
            <p className="text-sm font-bold">{name}</p>
            {tagline.trim() && <p>{tagline.trim()}</p>}
            {current && (
              <>
                {receiptShowsLocation && <p>{current.name}</p>}
                <p className="whitespace-pre-line">{current.address}</p>
              </>
            )}
            {phone.trim() && <p>{t('pos:receipt.phone', { phone: phone.trim() })}</p>}
            {taxRegNo.trim() && <p>{t('pos:receipt.taxRegNo', { number: taxRegNo.trim() })}</p>}
          </div>
        </CardContent>
      </Card>
      {guard.dialog}
    </div>
  );
}

/**
 * A-392: one row per situation, in the order staff meet them. With a kitchen screen the food has
 * its own clocks and a phone order is timed by them (or, with no food in the kitchen, like a held
 * sale); without one, phone orders have their own row.
 */
const ROWS_WITH_SCREEN = ['kitchen', 'collect', 'tables', 'held'] as const;
const ROWS_WITHOUT_SCREEN = ['phone', 'tables', 'held'] as const;
type WaitKind = keyof WaitTimes;

/**
 * Server field errors → i18n keys. Our own messages are keys already; the server's wait-time check
 * (backend 2c0b5e5) answers `fieldErrors["waitTimes.<kind>"]` with English text in an array.
 */
function serverFieldErrors(fe: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, raw] of Object.entries(fe)) {
    const msg = Array.isArray(raw) ? raw[0] : raw;
    if (typeof msg !== 'string') continue;
    if (path.startsWith('waitTimes.') && !msg.startsWith('validation.'))
      out[path] = /red must be more/i.test(msg)
        ? 'validation.redAfterAmber'
        : 'validation.wholeMinutes';
    else out[path] = msg;
  }
  return out;
}

function StripPreview({ tone, children }: { tone: 'amber' | 'red'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-block rounded px-1.5 text-[11px] leading-[18px] font-black tracking-wider whitespace-nowrap uppercase',
        tone === 'amber' ? 'bg-status-warning text-black' : 'bg-destructive text-white',
      )}
    >
      {children}
    </span>
  );
}

/**
 * A-390, A-392: when a Current Sales tile gets its Warning, then Act now strip (A-372), per
 * situation. Each row shows the strip itself and when its clock starts; whole minutes, Act now
 * after Warning.
 */
function WaitTimesFields({
  value,
  onChange,
  errors,
  kitchenScreen,
}: {
  value: WaitTimes;
  onChange: (next: WaitTimes) => void;
  errors: Record<string, string>;
  kitchenScreen: boolean;
}) {
  const { t } = useTranslation(['settings', 'pos']);
  const baseId = useId();
  const rows: readonly WaitKind[] = kitchenScreen ? ROWS_WITH_SCREEN : ROWS_WITHOUT_SCREEN;
  const set = (kind: WaitKind, level: 'amber' | 'red', raw: string) =>
    onChange({ ...value, [kind]: { ...value[kind], [level]: Math.trunc(Number(raw)) || 0 } });
  const isDefault = rows.every(
    (k) =>
      value[k].amber === DEFAULT_WAIT_TIMES[k].amber && value[k].red === DEFAULT_WAIT_TIMES[k].red,
  );
  const minutes = (kind: WaitKind, level: 'amber' | 'red', label: string) => (
    <span className="flex items-center gap-1.5">
      <Input
        id={`${baseId}-${kind}-${level}`}
        type="number"
        inputMode="numeric"
        min={1}
        max={600}
        className="w-20 tabular"
        aria-label={label}
        value={value[kind][level] || ''}
        aria-invalid={!!errors[`waitTimes.${kind}.${level}`]}
        onChange={(e) => set(kind, level, e.target.value)}
      />
      <span className="text-sm text-muted-foreground">{t('settings:business.waitTimes.min')}</span>
    </span>
  );
  return (
    <fieldset className="space-y-3 sm:col-span-2">
      <legend className="flex w-full items-center justify-between gap-3 border-t pt-4 text-sm font-medium">
        {t('settings:business.waitTimes.title')}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isDefault}
          onClick={() => onChange({ ...value, ...pickDefaults(rows) })}
        >
          {t('settings:business.waitTimes.reset')}
        </Button>
      </legend>
      <p className="text-sm text-muted-foreground">{t('settings:business.waitTimes.hint')}</p>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[40rem] text-sm">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('settings:business.waitTimes.situation')}
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('settings:business.waitTimes.clock')}
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('settings:business.waitTimes.warning')}
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('settings:business.waitTimes.act')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((kind) => {
              const name = t(`settings:business.waitTimes.rows.${kind}.name`);
              const error =
                errors[`waitTimes.${kind}.red`] ??
                errors[`waitTimes.${kind}.amber`] ??
                errors[`waitTimes.${kind}`];
              return (
                <tr key={kind} className="border-t align-top">
                  <th scope="row" className="px-3 py-2.5 text-left font-medium">
                    {name}
                    {error && (
                      <p className="mt-1 text-xs font-normal text-status-danger-fg" role="alert">
                        {t(`common:${error}`)}
                      </p>
                    )}
                  </th>
                  <td className="px-3 py-2.5 text-muted-foreground">
                    {t(`settings:business.waitTimes.rows.${kind}.clock`)}
                  </td>
                  {(['amber', 'red'] as const).map((level) => (
                    <td key={level} className="px-3 py-2.5">
                      <span className="flex flex-col items-start gap-1.5">
                        <StripPreview tone={level}>
                          {/* The strip as Current Sales shows it. */}
                          {t(`pos:classic.waitBand.${kind}.${level}`)}
                        </StripPreview>
                        {minutes(
                          kind,
                          level,
                          `${name}: ${t(
                            level === 'amber'
                              ? 'settings:business.waitTimes.warning'
                              : 'settings:business.waitTimes.act',
                          )}`,
                        )}
                      </span>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </fieldset>
  );
}

function pickDefaults(rows: readonly WaitKind[]): Partial<WaitTimes> {
  return Object.fromEntries(rows.map((k) => [k, { ...DEFAULT_WAIT_TIMES[k] }]));
}
