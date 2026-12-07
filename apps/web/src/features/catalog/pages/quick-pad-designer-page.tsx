import type {
  CategoryTreeNode,
  LocationProduct,
  QuickPadLayout,
  TileColourStrength,
  TileShade,
  UpdateQuickPadLayoutRequest,
} from '@rbp/types';
import { TILE_COLOUR_STRENGTHS, TILE_COLUMN_CHOICES, TILE_SHADES } from '@rbp/types';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  ColorSwatchPicker,
  PageHeader,
  ProductTile,
  RadioCard,
  RadioGroup,
  ResponsiveDialog,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  toast,
} from '@rbp/ui';
import { cn, formatDateTime } from '@rbp/utils';
import { ChevronRightIcon, FolderIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { NeedsApi } from '@/components/needs-api';
import { localeFor } from '@/app/i18n';
import { QueryError } from '@/components/query-error';
import { Screen } from '@/components/screen';
import { useUnsavedChangesGuard } from '@/components/unsaved-changes-guard';
import { useErrorMessage } from '@/components/use-error-message';
import { useMe } from '@/features/auth/api/queries';
import { ClassicItemTile } from '@/features/pos/classic/classic-item-tile';
import { strengthOf, tileColors } from '@/features/pos/classic/tile-colors';
import { useUiMode } from '@/features/ui-mode/use-ui-mode';
import { useListParams } from '@/lib/use-list-params';
import { PageBreadcrumbs } from '@/navigation/page-breadcrumbs';
import {
  useCategoryTree,
  useDevices,
  useLocationProducts,
  useQuickPadLayout,
  useResetDeviceLayout,
  useUpdateQuickPadLayout,
} from '../api/queries';
import { SortableList } from '../components/sortable-list';
import { useLocalizedName } from '../lib/localized-name';
import {
  buildPadModel,
  type PadCategory,
  type PadModel,
  reorderWithin,
} from '../lib/quick-pad-model';
import { canSell, stockChip, unavailableLabel } from '../lib/stock';

/** CAT-007 Quick Pad Designer: per-location button order and colours (REQ-110…149, REQ-177). */
export function QuickPadDesignerPage() {
  const { t } = useTranslation('catalog');
  const { data: me } = useMe();
  const list = useListParams({ filterKeys: ['location', 'device'] });
  const locationId = list.filters.location ?? me?.currentLocation?.id ?? '';
  const tree = useCategoryTree({ active: true, counts: false });
  const products = useLocationProducts({ locationId });
  const devices = useDevices(locationId);
  const deviceId = list.filters.device ?? null;
  const device = devices.data?.find((d) => d.id === deviceId);
  const layout = useQuickPadLayout(locationId, deviceId);
  const error = tree.error ?? products.error ?? layout.error;

  return (
    <Screen id="CAT-007" title={t('nav:items.quickPad')} className="space-y-section">
      <PageHeader
        eyebrow={<PageBreadcrumbs />}
        title={t('nav:items.quickPad')}
        description={t('quickPad.hint')}
        actions={
          <div className="flex flex-wrap gap-2">
            {me && me.locations.length > 1 && (
              <Select
                value={locationId}
                onValueChange={(v) => {
                  list.setFilter('device', null);
                  list.setFilter('location', v);
                }}
              >
                <SelectTrigger className="w-56" aria-label={t('common.location')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {me.locations.map((l) => (
                    <SelectItem key={l.id} value={l.id}>
                      {l.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Select
              value={deviceId ?? 'all'}
              onValueChange={(v) => list.setFilter('device', v === 'all' ? null : v)}
            >
              <SelectTrigger className="w-64" aria-label={t('quickPad.appliesTo')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('quickPad.allDevices')}</SelectItem>
                {devices.data
                  ?.filter((d) => d.type === 'POS_TERMINAL' || d.type === 'TABLET')
                  .map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
        }
      />
      {error ? (
        <QueryError
          error={error}
          onRetry={() => {
            void tree.refetch();
            void products.refetch();
            void layout.refetch();
          }}
        />
      ) : !tree.data || !products.data || !layout.data ? (
        <div className="space-y-4">
          <Skeleton className="h-20" />
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
            <Skeleton className="h-96" />
            <Skeleton className="h-96" />
          </div>
        </div>
      ) : (
        <Designer
          // Fresh draft per location and after every save.
          key={`${locationId}:${deviceId ?? '-'}:${layout.data.source}:${layout.data.updatedAt ?? 'default'}`}
          tree={tree.data}
          products={products.data}
          layout={layout.data}
          locationName={me?.locations.find((l) => l.id === locationId)?.name ?? ''}
          deviceName={device?.name ?? null}
        />
      )}
    </Screen>
  );
}

const draftOf = (layout: QuickPadLayout): UpdateQuickPadLayoutRequest => ({
  categoryOrder: layout.categoryOrder,
  categoryColors: layout.categoryColors,
  productOrder: layout.productOrder,
  tileShade: layout.tileShade,
  tileColours: layout.tileColours,
  tileColumns: layout.tileColumns,
  productColors: layout.productColors,
  tapAddsMore: layout.tapAddsMore,
});

/** Three of the default swatches, shown Soft and Bright on the Colours choice (A-415). */
const SAMPLE_COLOURS = ['oklch(0.62 0.17 30)', 'oklch(0.72 0.14 100)', 'oklch(0.65 0.15 145)'];

/** Classic tiles are this tall on the POS (row pitch, `use-tile-layout`). */
const TILE_HEIGHT = 'h-[5.5rem]';

type Coloring =
  | { kind: 'category'; id: string; name: string }
  | { kind: 'product'; id: string; name: string; categoryId: string };

function Designer({
  tree,
  products,
  layout,
  locationName,
  deviceName,
}: {
  tree: CategoryTreeNode[];
  products: LocationProduct[];
  layout: QuickPadLayout;
  locationName: string;
  /** Editing one device's layout instead of the location's. */
  deviceName: string | null;
}) {
  const { t, i18n } = useTranslation('catalog');
  const locale = localeFor(i18n.language);
  const errorMessage = useErrorMessage();
  const save = useUpdateQuickPadLayout(layout.locationId, layout.deviceId);
  const resetDevice = useResetDeviceLayout(layout.locationId);
  const [draft, setDraft] = useState(() => draftOf(layout));
  const localize = useLocalizedName();
  // Starts on the top level; a parent with only sub-categories shows them as cards to open.
  const [level, setLevel] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  /** The category, or the item (with its category), whose colour dialog is open. */
  const [coloring, setColoring] = useState<Coloring | null>(null);

  const model = useMemo(
    () => buildPadModel(tree, products, draft, localize),
    [tree, products, draft, localize],
  );
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(layout));
  const siblings = model.childrenOf(level);
  const levelNode = level ? model.byId.get(level) : undefined;
  const current =
    (selected ? model.byId.get(selected) : undefined) ??
    (levelNode?.products.length ? levelNode : undefined) ??
    siblings[0];
  const shade = draft.tileShade ?? 'light';
  const colours = draft.tileColours ?? 'soft';

  // Level breadcrumb: Top level › Rice & Curry › …
  const trail: PadCategory[] = [];
  for (
    let node = levelNode;
    node;
    node = node.parentId ? model.byId.get(node.parentId) : undefined
  ) {
    trail.unshift(node);
  }

  const goTo = (nextLevel: string | null, nextSelected: string | null) => {
    setLevel(nextLevel);
    setSelected(nextSelected);
  };

  const onSave = () =>
    save.mutate(draft, {
      onSuccess: () =>
        toast.success(
          t('quickPad.saved', {
            location: deviceName ? `${locationName} · ${deviceName}` : locationName,
          }),
        ),
      onError: (e) => toast.error(errorMessage(e)),
    });

  const guard = useUnsavedChangesGuard(dirty && !save.isPending);

  return (
    <>
      {guard.dialog}
      {layout.deviceId && deviceName && (
        <Alert
          tone={layout.source === 'device' ? 'info' : 'neutral'}
          action={
            layout.source === 'device' ? (
              <NeedsApi capability="quickPadReset">
                <Button
                  variant="outline"
                  size="sm"
                  loading={resetDevice.isPending}
                  onClick={() =>
                    layout.deviceId &&
                    resetDevice.mutate(layout.deviceId, {
                      onSuccess: () =>
                        toast.success(t('quickPad.resetDone', { device: deviceName })),
                      onError: (e) => toast.error(errorMessage(e)),
                    })
                  }
                >
                  {t('quickPad.resetDevice')}
                </Button>
              </NeedsApi>
            ) : undefined
          }
        >
          {t(layout.source === 'device' ? 'quickPad.deviceCustom' : 'quickPad.deviceInherits', {
            device: deviceName,
          })}
        </Alert>
      )}
      {model.childrenOf(null).length === 0 && (
        // Only items sold at this location get a button; with none, both lists would just be empty.
        <Alert
          tone="info"
          action={
            <Button asChild variant="outline" size="sm">
              <Link
                to={`/catalog/location-products?location=${encodeURIComponent(layout.locationId)}`}
              >
                {t('quickPad.nothingSoldAction')}
              </Link>
            </Button>
          }
        >
          {t('quickPad.nothingSold')}
        </Alert>
      )}

      {/* Tile settings: they change the tiles below straight away. */}
      <Card className="flex-row flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
        <div className="flex items-center gap-2">
          <label htmlFor="quick-pad-tile-columns" className="text-sm font-medium whitespace-nowrap">
            {t('quickPad.tileColumns.label')}
          </label>
          <Select
            value={draft.tileColumns ? String(draft.tileColumns) : 'auto'}
            onValueChange={(v) =>
              setDraft((d) => ({ ...d, tileColumns: v === 'auto' ? null : Number(v) }))
            }
          >
            <SelectTrigger
              id="quick-pad-tile-columns"
              className="w-56"
              title={t('quickPad.tileColumns.hint')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">{t('quickPad.tileColumns.auto')}</SelectItem>
              {TILE_COLUMN_CHOICES.map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <p id="quick-pad-shade" className="text-sm font-medium whitespace-nowrap">
            {t('quickPad.tileShade.title')}
          </p>
          <RadioGroup
            aria-labelledby="quick-pad-shade"
            aria-describedby="quick-pad-shade-hint"
            value={shade}
            onValueChange={(v) => setDraft((d) => ({ ...d, tileShade: v as TileShade }))}
            className="flex flex-wrap gap-2"
          >
            {TILE_SHADES.map((s) => (
              <RadioCard
                key={s}
                value={s}
                className="min-h-10 w-auto gap-2 px-2 py-1.5 text-sm"
                title={
                  <span className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="size-5 rounded border"
                      style={{
                        backgroundColor: tileColors(
                          s,
                          current?.color ?? 'var(--primary)',
                          false,
                          colours,
                        ).backgroundColor,
                      }}
                    />
                    {t(`quickPad.tileShade.${s}`)}
                  </span>
                }
              />
            ))}
          </RadioGroup>
          <p id="quick-pad-shade-hint" className="sr-only">
            {t('quickPad.tileShade.hint')}
          </p>
        </div>
        {/* Soft (as stored) or Bright: tiles, category colours and the classic buttons (A-415). */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <p id="quick-pad-colours" className="text-sm font-medium whitespace-nowrap">
            {t('quickPad.tileColours.title')}
          </p>
          <RadioGroup
            aria-labelledby="quick-pad-colours"
            aria-describedby="quick-pad-colours-hint"
            value={colours}
            onValueChange={(v) => setDraft((d) => ({ ...d, tileColours: v as TileColourStrength }))}
            className="flex flex-wrap gap-2"
          >
            {TILE_COLOUR_STRENGTHS.map((c) => (
              <RadioCard
                key={c}
                value={c}
                className="min-h-10 w-auto gap-2 px-2 py-1.5 text-sm"
                title={
                  <span className="flex items-center gap-2">
                    <span aria-hidden className="flex overflow-hidden rounded border">
                      {SAMPLE_COLOURS.map((sample) => (
                        <span
                          key={sample}
                          className="size-5"
                          style={{ backgroundColor: strengthOf(sample, c) }}
                        />
                      ))}
                    </span>
                    {t(`quickPad.tileColours.${c}`)}
                  </span>
                }
              />
            ))}
          </RadioGroup>
          <p id="quick-pad-colours-hint" className="sr-only">
            {t('quickPad.tileColours.hint')}
          </p>
        </div>
        <label className="flex items-start gap-2 text-sm pointer-coarse:min-h-11">
          <Checkbox
            checked={draft.tapAddsMore ?? false}
            onCheckedChange={(v) => setDraft((d) => ({ ...d, tapAddsMore: v === true }))}
            aria-describedby="quick-pad-tap-adds-more-hint"
          />
          <span>
            <span className="font-medium">{t('quickPad.tapAddsMore.label')}</span>
            <span id="quick-pad-tap-adds-more-hint" className="block text-muted-foreground">
              {t('quickPad.tapAddsMore.hint')}
            </span>
          </span>
        </label>
        <p className="ml-auto text-sm text-muted-foreground">
          {layout.updatedAt
            ? t('quickPad.lastSaved', { when: formatDateTime(layout.updatedAt, { locale }) })
            : t('quickPad.neverSaved')}
        </p>
      </Card>

      {/* The pad as the POS lays it out: category rail and tiles, each scrolling on its own. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:h-[calc(100dvh-13rem)] lg:min-h-[30rem] lg:grid-cols-[20rem_minmax(0,1fr)]">
        <Card className="flex min-h-0 flex-col gap-0 overflow-hidden py-0">
          <div className="space-y-1 border-b px-3 py-2.5">
            <h2 className="text-sm font-semibold">{t('quickPad.categories')}</h2>
            <nav
              aria-label={t('quickPad.categories')}
              className="flex flex-wrap items-center gap-1 text-sm"
            >
              <Button
                variant="link"
                className="h-auto p-0"
                disabled={!level}
                onClick={() => goTo(null, null)}
              >
                {t('quickPad.levelRoot')}
              </Button>
              {trail.map((node) => (
                <span key={node.id} className="flex items-center gap-1">
                  <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
                  <Button
                    variant="link"
                    className="h-auto p-0"
                    disabled={node.id === level && current?.id === node.id}
                    // The current level's own items (if any) open from its crumb.
                    onClick={() => goTo(node.id, node.products.length ? node.id : null)}
                  >
                    {node.name}
                  </Button>
                </span>
              ))}
            </nav>
          </div>
          <div className="max-h-80 min-h-0 flex-1 overflow-y-auto p-2 lg:max-h-none">
            <SortableList
              label={t('quickPad.categories')}
              density="compact"
              items={siblings}
              getId={(c) => c.id}
              getLabel={(c) => c.name}
              onReorder={(ids) =>
                setDraft((d) => ({ ...d, categoryOrder: reorderWithin(d.categoryOrder, ids) }))
              }
              itemClassName={(c) =>
                c.id === current?.id
                  ? 'border-primary bg-primary/10 ring-1 ring-primary'
                  : undefined
              }
              renderItem={(c) => (
                <div className="flex items-center gap-0.5">
                  <ColorDot
                    color={strengthOf(c.color, colours)}
                    label={t('quickPad.colorFor', { name: c.name })}
                    onClick={() => setColoring({ kind: 'category', id: c.id, name: c.name })}
                  />
                  <button
                    type="button"
                    onClick={() => setSelected(c.id)}
                    aria-pressed={c.id === current?.id}
                    className="flex touch-safe min-h-9 min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-1.5 text-left text-sm font-medium focus-ring hover:bg-accent"
                  >
                    <span className="line-clamp-2 min-w-0 break-words">{c.name}</span>
                    <span className="rounded-full bg-muted px-2 text-xs text-muted-foreground tabular">
                      {c.total}
                    </span>
                  </button>
                  {model.childrenOf(c.id).length > 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('quickPad.drill', { name: c.name })}
                      onClick={() => goTo(c.id, null)}
                    >
                      <ChevronRightIcon />
                    </Button>
                  )}
                </div>
              )}
            />
          </div>
        </Card>

        <Card className="flex min-h-0 flex-col gap-0 overflow-hidden py-0">
          {current ? (
            <TileCanvas
              key={current.id}
              category={current}
              model={model}
              shade={shade}
              colours={colours}
              columns={draft.tileColumns ?? null}
              locale={locale}
              onColor={setColoring}
              onOpen={(sub) => goTo(current.id, sub.id)}
              onReorder={(ids) =>
                setDraft((d) => ({
                  ...d,
                  productOrder: { ...d.productOrder, [current.id]: ids },
                }))
              }
            />
          ) : (
            <p className="p-4 text-sm text-muted-foreground">{t('quickPad.noProducts')}</p>
          )}
        </Card>
      </div>

      {dirty && (
        <div
          role="region"
          aria-label={t('common.save')}
          className="sticky bottom-0 z-30 -mx-page flex flex-wrap items-center justify-end gap-2 border-t bg-background/95 px-page py-3 shadow-lg backdrop-blur"
        >
          <Button
            variant="outline"
            onClick={() => setDraft(draftOf(layout))}
            disabled={save.isPending}
          >
            {t('common.discard')}
          </Button>
          <Button onClick={onSave} loading={save.isPending}>
            {t('common.save')}
          </Button>
        </div>
      )}

      <ResponsiveDialog
        open={!!coloring}
        onOpenChange={(open) => !open && setColoring(null)}
        title={t(coloring?.kind === 'product' ? 'quickPad.itemColorFor' : 'quickPad.colorFor', {
          name: coloring?.name ?? '',
        })}
        closeLabel={t('common.cancel')}
        footer={
          <Button
            variant="outline"
            onClick={() => {
              if (!coloring) return;
              setDraft((d) => {
                if (coloring.kind === 'product') {
                  const { [coloring.id]: _removed, ...rest } = d.productColors ?? {};
                  return { ...d, productColors: rest };
                }
                const { [coloring.id]: _removed, ...rest } = d.categoryColors;
                return { ...d, categoryColors: rest };
              });
              setColoring(null);
            }}
          >
            {t(coloring?.kind === 'product' ? 'quickPad.autoColor' : 'quickPad.resetColor')}
          </Button>
        }
      >
        {coloring && (
          <ColorSwatchPicker
            label={t('common.color')}
            customLabel={t('common.customColor')}
            value={
              coloring.kind === 'product'
                ? model.colorOf(coloring.id, model.byId.get(coloring.categoryId) ?? { color: '' })
                : (model.byId.get(coloring.id)?.color ?? '')
            }
            onChange={(color) =>
              setDraft((d) =>
                coloring.kind === 'product'
                  ? { ...d, productColors: { ...d.productColors, [coloring.id]: color } }
                  : { ...d, categoryColors: { ...d.categoryColors, [coloring.id]: color } },
              )
            }
          />
        )}
      </ResponsiveDialog>
    </>
  );
}

/** A round colour swatch that opens the colour dialog. */
function ColorDot({
  color,
  label,
  onClick,
}: {
  color: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex size-8 touch-safe shrink-0 items-center justify-center rounded-lg focus-ring hover:bg-accent"
    >
      <span className="size-5 rounded-full border shadow-xs" style={{ background: color }} />
    </button>
  );
}

/**
 * One category's part of the pad: its sub-categories (drill in) and its item tiles, drawn exactly
 * as the POS in the current screen style draws them, in the chosen shade and items per row.
 */
function TileCanvas({
  category,
  model,
  shade,
  colours,
  columns,
  locale,
  onColor,
  onOpen,
  onReorder,
}: {
  category: PadCategory;
  model: PadModel;
  shade: TileShade;
  colours: TileColourStrength;
  columns: number | null;
  locale: string;
  onColor: (c: Coloring) => void;
  onOpen: (sub: PadCategory) => void;
  onReorder: (ids: string[]) => void;
}) {
  const { t } = useTranslation('catalog');
  const { t: tCommon } = useTranslation();
  const { classic } = useUiMode();
  const subs = model.childrenOf(category.id);
  const gridColumns = columns
    ? `repeat(${columns}, minmax(0, 1fr))`
    : 'repeat(auto-fill, minmax(8.5rem, 1fr))';

  return (
    <>
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <ColorDot
          color={strengthOf(category.color, colours)}
          label={t('quickPad.colorFor', { name: category.name })}
          onClick={() => onColor({ kind: 'category', id: category.id, name: category.name })}
        />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">{category.name}</h2>
          <p className="truncate text-xs text-muted-foreground">{t('quickPad.canvasHint')}</p>
        </div>
        <span className="rounded-full bg-muted px-2.5 py-0.5 text-sm text-muted-foreground tabular">
          {category.total}
        </span>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {subs.length > 0 && (
          <section aria-label={t('quickPad.subcategories')} className="space-y-2">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t('quickPad.subcategories')}
            </h3>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-2">
              {subs.map((sub) => (
                <li key={sub.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(sub)}
                    aria-label={t('quickPad.drill', { name: sub.name })}
                    className="flex min-h-14 w-full items-center gap-2 rounded-xl border border-l-4 bg-card px-3 py-2 text-left shadow-xs focus-ring transition-shadow hover:bg-accent hover:shadow-md"
                    style={{ borderLeftColor: strengthOf(sub.color, colours) }}
                  >
                    <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium break-words">
                      {sub.name}
                    </span>
                    <span className="rounded-full bg-muted px-2 text-xs text-muted-foreground tabular">
                      {sub.total}
                    </span>
                    <ChevronRightIcon
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {category.products.length > 0 ? (
          <SortableList
            layout="grid"
            label={t('quickPad.products', { category: category.name })}
            className="gap-2"
            style={{ gridTemplateColumns: gridColumns }}
            items={category.products}
            getId={(p) => p.productId}
            getLabel={(p) => p.name}
            onReorder={onReorder}
            renderControls={(p) => (
              // This item's tile colour (A-317): automatic until one is picked.
              <ColorDot
                color={strengthOf(model.colorOf(p.productId, category), colours)}
                label={t('quickPad.itemColorFor', { name: p.name })}
                onClick={() =>
                  onColor({
                    kind: 'product',
                    id: p.productId,
                    name: p.name,
                    categoryId: category.id,
                  })
                }
              />
            )}
            renderItem={(p) => (
              // What the cashier sees (not clickable here: the strip below holds the controls).
              <div aria-hidden inert className={cn(TILE_HEIGHT, 'pointer-events-none')}>
                {classic ? (
                  <ClassicItemTile
                    product={p}
                    name={p.name}
                    color={model.colorOf(p.productId, category)}
                    inCart={0}
                    shade={shade}
                    colours={colours}
                    onAdd={() => undefined}
                  />
                ) : (
                  <ProductTile
                    className="h-full min-h-0 w-full"
                    name={p.name}
                    imageUrl={p.imageUrl}
                    price={p.price}
                    locale={locale}
                    code={p.code}
                    color={model.colorOf(p.productId, category)}
                    stockNote={stockChip(p, tCommon)}
                    unavailable={!canSell(p)}
                    unavailableLabel={unavailableLabel(p, tCommon)}
                  />
                )}
              </div>
            )}
          />
        ) : (
          subs.length === 0 && (
            <p className="text-sm text-muted-foreground">{t('quickPad.noProducts')}</p>
          )
        )}
      </div>
    </>
  );
}
