import { isApiError } from '@rbp/api-client';
import type { BusinessSettings, CustomerDisplayOptions } from '@rbp/types';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ColorSwatchPicker,
  Input,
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
import { businessSchema, toFieldErrors } from '@rbp/validation';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QueryError } from '@/components/query-error';
import { Screen } from '@/components/screen';
import { useUnsavedChangesGuard } from '@/components/unsaved-changes-guard';
import { useErrorMessage } from '@/components/use-error-message';
import { useMyLocations } from '@/features/inventory/lib/use-locations';
import { ModernThemePicker } from '@/features/ui-mode/modern-theme-picker';
import { PalettePicker } from '@/features/ui-mode/palette-picker';
import { UiModePicker } from '@/features/ui-mode/ui-mode-picker';
import { PageBreadcrumbs } from '@/navigation/page-breadcrumbs';
import { useAccess } from '@/features/auth/hooks/use-access';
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
    customerDisplay,
  };
  const dirty =
    (Object.keys(body) as (keyof typeof body)[]).some(
      (k) => k !== 'customerDisplay' && body[k] !== saved[k],
    ) ||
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
        if (fe && typeof fe === 'object') setErrors(fe as Record<string, string>);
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
          {hasFeature('TABLE_MANAGEMENT') && (
            <fieldset className="space-y-3 sm:col-span-2">
              <legend className="w-full border-t pt-4 text-sm font-medium">
                {t('business.restaurant')}
              </legend>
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
            </fieldset>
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
