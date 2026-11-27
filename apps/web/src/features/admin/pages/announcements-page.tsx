import type { AnnouncementLevel } from '@rbp/types';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  StatusBadge,
  Textarea,
  toast,
} from '@rbp/ui';
import { announcementSchema, toFieldErrors } from '@rbp/validation';
import { MegaphoneIcon } from 'lucide-react';
import { useState } from 'react';
import { Screen } from '@/components/screen';
import { supports } from '@/lib/integration';
import {
  useAdminCan,
  useAdminTenants,
  useAnnouncements,
  useSendAnnouncement,
  useWithdrawAnnouncement,
} from '../api/queries';
import { Field } from '../components/field';
import { NeedsApiNotice } from '../components/needs-api-notice';
import { adminErrorText, serverFieldErrors } from '../lib/error-text';
import { formatDateTime } from '../lib/format';

const empty = () => ({
  title: '',
  body: '',
  level: 'INFO' as AnnouncementLevel,
  everyone: true,
  tenantIds: [] as string[],
  expires: '',
});

/** ADM-007 tell businesses something (maintenance, billing, new features) without calling each. */
export function AnnouncementsPage() {
  const can = useAdminCan('announcements.manage');
  const tenants = useAdminTenants();
  const list = useAnnouncements();
  const send = useSendAnnouncement();
  const withdraw = useWithdrawAnnouncement();
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (!supports('adminAnnouncements'))
    return (
      <Screen id="ADM-007" title="Announcements">
        <NeedsApiNotice
          capability="adminAnnouncements"
          text="The server has no announcements yet."
        />
      </Screen>
    );

  const submit = () => {
    if (!form.everyone && form.tenantIds.length === 0) {
      setErrors({ tenantIds: 'Pick at least one business, or send to everyone' });
      return;
    }
    const parsed = announcementSchema.safeParse({
      title: form.title,
      body: form.body,
      level: form.level,
      tenantIds: form.everyone ? [] : form.tenantIds,
      ...(form.expires ? { expiresAt: `${form.expires}T23:59:59.000Z` } : {}),
    });
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    send.mutate(parsed.data, {
      onSuccess: () => {
        toast.success('Announcement sent');
        setForm(empty());
      },
      onError: (e) => {
        setErrors(serverFieldErrors(e));
        toast.error(adminErrorText(e));
      },
    });
  };

  const nameOf = (id: string) => tenants.data?.find((t) => t.id === id)?.name ?? id;
  const now = new Date().toISOString();

  return (
    <Screen id="ADM-007" title="Announcements">
      <div className="space-y-4">
        <PageHeader
          title="Announcements"
          description="A banner at the top of the app for the businesses you pick. Staff see it within a minute and can dismiss it."
        />
        {can && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">New announcement</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field label="Title" error={errors.title} wide>
                {(id) => (
                  <Input
                    id={id}
                    maxLength={80}
                    value={form.title}
                    placeholder="e.g. Scheduled maintenance"
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Message" error={errors.body} wide>
                {(id) => (
                  <Textarea
                    id={id}
                    rows={3}
                    maxLength={500}
                    value={form.body}
                    placeholder="e.g. The system will be offline on Sunday from 2 to 3 am."
                    onChange={(e) => setForm({ ...form, body: e.target.value })}
                  />
                )}
              </Field>
              <div className="space-y-1.5">
                <p className="text-sm font-medium">Type</p>
                <RadioGroup
                  value={form.level}
                  onValueChange={(v) => setForm({ ...form, level: v as AnnouncementLevel })}
                  className="flex gap-4"
                >
                  <label className="flex items-center gap-2 text-sm">
                    <RadioGroupItem value="INFO" /> Information
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <RadioGroupItem value="WARNING" /> Warning
                  </label>
                </RadioGroup>
              </div>
              <Field
                label="Show until"
                hint="Empty = until you withdraw it"
                error={errors.expiresAt}
              >
                {(id) => (
                  <Input
                    id={id}
                    type="date"
                    value={form.expires}
                    onChange={(e) => setForm({ ...form, expires: e.target.value })}
                  />
                )}
              </Field>
              <div className="space-y-2 sm:col-span-2">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <Checkbox
                    checked={form.everyone}
                    onCheckedChange={(on) => setForm({ ...form, everyone: on === true })}
                  />
                  Every business
                </label>
                {!form.everyone && (
                  <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-3">
                    {(tenants.data ?? []).map((t) => (
                      <label key={t.id} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={form.tenantIds.includes(t.id)}
                          onCheckedChange={(on) =>
                            setForm({
                              ...form,
                              tenantIds: on
                                ? [...form.tenantIds, t.id]
                                : form.tenantIds.filter((x) => x !== t.id),
                            })
                          }
                        />
                        {t.name}{' '}
                        <span className="font-mono text-xs text-muted-foreground">{t.code}</span>
                      </label>
                    ))}
                  </div>
                )}
                {errors.tenantIds && (
                  <p className="text-xs text-status-danger-fg" role="alert">
                    {errors.tenantIds}
                  </p>
                )}
              </div>
              <div className="flex justify-end sm:col-span-2">
                <Button loading={send.isPending} onClick={submit}>
                  <MegaphoneIcon aria-hidden />
                  Send
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Sent</CardTitle>
          </CardHeader>
          <CardContent>
            {list.isPending ? (
              <LoadingState />
            ) : list.isError ? (
              <ErrorState
                description={adminErrorText(list.error)}
                onRetry={() => void list.refetch()}
              />
            ) : list.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
            ) : (
              <ul className="divide-y">
                {list.data.map((a) => {
                  const live = !a.withdrawnAt && (!a.expiresAt || a.expiresAt > now);
                  return (
                    <li key={a.id} className="flex flex-wrap items-start gap-3 py-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="flex flex-wrap items-center gap-2 font-medium">
                          {a.title}
                          <StatusBadge size="sm" tone={a.level === 'WARNING' ? 'warning' : 'info'}>
                            {a.level === 'WARNING' ? 'Warning' : 'Information'}
                          </StatusBadge>
                          <StatusBadge size="sm" tone={live ? 'success' : 'neutral'}>
                            {a.withdrawnAt ? 'Withdrawn' : live ? 'Showing' : 'Ended'}
                          </StatusBadge>
                        </p>
                        <p className="text-sm">{a.body}</p>
                        <p className="text-xs text-muted-foreground">
                          {a.tenantIds.length
                            ? a.tenantIds.map(nameOf).join(', ')
                            : 'Every business'}{' '}
                          · {formatDateTime(a.createdAt)} by {a.createdBy}
                          {a.expiresAt && ` · until ${formatDateTime(a.expiresAt)}`}
                        </p>
                      </div>
                      {live && can && (
                        <Button
                          variant="outline"
                          size="sm"
                          loading={withdraw.isPending && withdraw.variables === a.id}
                          onClick={() =>
                            withdraw.mutate(a.id, {
                              onSuccess: () => toast.success('Announcement withdrawn'),
                              onError: (e) => toast.error(adminErrorText(e)),
                            })
                          }
                        >
                          Withdraw
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </Screen>
  );
}
