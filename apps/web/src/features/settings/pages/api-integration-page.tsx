import {
  Alert,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  PageHeader,
  StatCard,
  StatusBadge,
  Switch,
  type StatusTone,
} from '@rbp/ui';
import { CircleCheckIcon, PlugZapIcon, TriangleAlertIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Screen } from '@/components/screen';
import { env } from '@/lib/env';
import {
  backendIssueFor,
  CAPABILITIES,
  CAPABILITY_ENDPOINTS,
  SCREEN_ENDPOINTS,
  supports,
} from '@/lib/integration';
import { isPendingScreen, NAV_GROUPS } from '@/navigation/nav-config';
import { PageBreadcrumbs } from '@/navigation/page-breadcrumbs';
import { useUiStore } from '@/stores/ui-store';

type Status = 'connected' | 'needsApi' | 'backendIssue';

const TONE: Record<Status, StatusTone> = {
  connected: 'success',
  needsApi: 'warning',
  backendIssue: 'danger',
};

interface Row {
  key: string;
  label: string;
  path?: string;
  status: Status;
  endpoints: string[];
  issueRef?: string;
}

/** Settings → API integration: which screens and actions the connected backend serves. */
export function ApiIntegrationPage() {
  const { t } = useTranslation('settings');
  const nav = (key: string) => t(`nav:items.${key}`);

  const groups = NAV_GROUPS.map((g) => ({
    key: g.key,
    rows: g.items
      .filter((i) => i.key !== 'apiIntegration')
      .map((i): Row => {
        const issue = backendIssueFor(i.key);
        const status: Status = isPendingScreen(i)
          ? 'needsApi'
          : issue
            ? 'backendIssue'
            : 'connected';
        return {
          key: i.key,
          label: nav(i.key),
          path: i.path,
          status,
          endpoints:
            status === 'needsApi' ? (SCREEN_ENDPOINTS[i.key] ?? []) : (issue?.endpoints ?? []),
          ...(status === 'backendIssue' && issue ? { issueRef: issue.ref } : {}),
        };
      }),
  })).filter((g) => g.rows.length > 0);

  const actions: Row[] = CAPABILITIES.map((c) => ({
    key: c,
    label: t(`apiIntegration.actions.${c}`),
    status: supports(c) ? 'connected' : 'needsApi',
    endpoints: supports(c) ? [] : CAPABILITY_ENDPOINTS[c],
  }));

  const all = [...groups.flatMap((g) => g.rows), ...actions];
  const count = (s: Status) => all.filter((r) => r.status === s).length;

  return (
    <Screen id="SET-011" title={t('apiIntegration.title')} className="space-y-section">
      <PageHeader
        eyebrow={<PageBreadcrumbs />}
        title={t('apiIntegration.title')}
        description={t('apiIntegration.hint')}
      />
      {env.isMock ? <Alert>{t('apiIntegration.mockNote')}</Alert> : <OnlyConnectedToggle />}
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label={t('apiIntegration.status.connected')}
          icon={CircleCheckIcon}
          value={count('connected')}
        />
        <StatCard
          label={t('apiIntegration.status.needsApi')}
          icon={PlugZapIcon}
          value={count('needsApi')}
          hint={t('apiIntegration.needsApiHint')}
        />
        <StatCard
          label={t('apiIntegration.status.backendIssue')}
          icon={TriangleAlertIcon}
          value={count('backendIssue')}
          hint={t('apiIntegration.backendIssueHint')}
        />
      </div>
      {groups.map((g) => (
        <StatusCard key={g.key} title={t(`nav:groups.${g.key}`)} rows={g.rows} />
      ))}
      <StatusCard
        title={t('apiIntegration.actionsTitle')}
        description={t('apiIntegration.actionsHint')}
        rows={actions}
      />
    </Screen>
  );
}

/** Hide the modules the server doesn't serve yet, or show them (demo) marked Needs API. */
function OnlyConnectedToggle() {
  const { t } = useTranslation('settings');
  const onlyConnected = useUiStore((s) => s.onlyConnected);
  const setOnlyConnected = useUiStore((s) => s.setOnlyConnected);
  return (
    <Card>
      <CardContent>
        <label className="flex items-start gap-3 text-sm pointer-coarse:min-h-11">
          <Switch
            checked={onlyConnected}
            onCheckedChange={setOnlyConnected}
            className="mt-0.5"
            aria-describedby="only-connected-hint"
          />
          <span>
            <span className="font-medium">{t('apiIntegration.onlyConnected')}</span>
            <span id="only-connected-hint" className="block text-muted-foreground">
              {t(
                onlyConnected
                  ? 'apiIntegration.onlyConnectedOn'
                  : 'apiIntegration.onlyConnectedOff',
              )}
            </span>
          </span>
        </label>
      </CardContent>
    </Card>
  );
}

function StatusCard({
  title,
  description,
  rows,
}: {
  title: string;
  description?: string;
  rows: Row[];
}) {
  const { t } = useTranslation('settings');
  return (
    <Card role="region" aria-label={title}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="p-0">
        <ul className="divide-y">
          {rows.map((r) => (
            <li
              key={r.key}
              className="grid gap-1 px-6 py-3 sm:grid-cols-[minmax(0,14rem)_8.5rem_minmax(0,1fr)] sm:items-center sm:gap-4"
            >
              <span className="font-medium">
                {r.path ? (
                  <Link to={r.path} className="underline-offset-2 hover:underline">
                    {r.label}
                  </Link>
                ) : (
                  r.label
                )}
              </span>
              <span>
                <StatusBadge tone={TONE[r.status]} size="sm">
                  {t(`apiIntegration.status.${r.status}`)}
                </StatusBadge>
              </span>
              <span className="text-sm text-muted-foreground">
                {r.endpoints.length > 0 && (
                  <span className="font-mono text-xs">{r.endpoints.join(' · ')}</span>
                )}
                {r.issueRef && (
                  <span className="ml-2 text-xs">
                    {t('apiIntegration.issueRef', { ref: r.issueRef })}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
