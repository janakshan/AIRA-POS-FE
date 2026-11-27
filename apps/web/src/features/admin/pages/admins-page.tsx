import type { AdminRole, PlatformAdmin } from '@rbp/types';
import { ADMIN_ROLES } from '@rbp/types';
import {
  Button,
  ConfirmDialog,
  ErrorState,
  ForbiddenState,
  Input,
  LoadingState,
  PageHeader,
  ResponsiveDialog,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from '@rbp/ui';
import { adminInviteSchema, toFieldErrors } from '@rbp/validation';
import { KeyRoundIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { Screen } from '@/components/screen';
import { supports } from '@/lib/integration';
import {
  useAdminCan,
  useAdminMe,
  useInviteAdmin,
  usePlatformAdmins,
  useResetAdminPassword,
  useUpdateAdmin,
} from '../api/queries';
import { Field } from '../components/field';
import { NeedsApiNotice } from '../components/needs-api-notice';
import { type OneTimeSecret, OneTimeSecretDialog } from '../components/one-time-secret-dialog';
import { ROLE_LABELS } from '../lib/demo-logins';
import { adminErrorText, serverFieldErrors } from '../lib/error-text';
import { formatDateTime } from '../lib/format';

const ROLE_HINTS: Record<AdminRole, string> = {
  SUPER_ADMIN: 'Everything, including billing, suspending tenants and managing admins.',
  SUPPORT: 'Tenants, users, devices, announcements and support sign-in. No billing or suspending.',
  READ_ONLY: 'Can look at everything, change nothing.',
};

/** ADM-006 platform admin logins and their roles (super admins only). */
export function AdminsPage() {
  const can = useAdminCan('admins.manage');
  const me = useAdminMe().data;
  const admins = usePlatformAdmins();
  const invite = useInviteAdmin();
  const update = useUpdateAdmin();
  const reset = useResetAdminPassword();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<{ name: string; email: string; role: AdminRole }>({
    name: '',
    email: '',
    role: 'SUPPORT',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [resetting, setResetting] = useState<PlatformAdmin | null>(null);
  const [secret, setSecret] = useState<OneTimeSecret | null>(null);

  if (!supports('adminAuth'))
    return (
      <Screen id="ADM-006" title="Admins">
        <NeedsApiNotice
          capability="adminAuth"
          text="The server only has a shared admin key, no named admin logins."
        />
      </Screen>
    );
  if (me && !can)
    return (
      <ForbiddenState
        title="Super admins only"
        description="Only super admins manage admin logins."
      />
    );
  if (admins.isPending) return <LoadingState label="Loading admins…" />;
  if (admins.isError)
    return (
      <ErrorState
        description={adminErrorText(admins.error)}
        onRetry={() => void admins.refetch()}
      />
    );

  const submit = () => {
    const parsed = adminInviteSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    invite.mutate(parsed.data, {
      onSuccess: ({ admin, password }) => {
        setOpen(false);
        setSecret({
          title: `${admin.name} can now sign in`,
          description: 'Send these to them over a private channel.',
          items: [
            { label: 'Email', value: admin.email },
            { label: 'Password', value: password },
          ],
        });
      },
      onError: (e) => {
        setErrors(serverFieldErrors(e));
        toast.error(adminErrorText(e));
      },
    });
  };

  const change = (a: PlatformAdmin, patch: Partial<Pick<PlatformAdmin, 'role' | 'status'>>) =>
    update.mutate(
      { id: a.id, patch },
      {
        onSuccess: () => toast.success(`${a.name} updated`),
        onError: (e) => toast.error(adminErrorText(e)),
      },
    );

  return (
    <Screen id="ADM-006" title="Admins">
      <div className="space-y-4">
        <PageHeader
          title="Admins"
          description="Who can use the platform console. Every action they take is in the activity log under their name."
          actions={
            <Button
              onClick={() => {
                setForm({ name: '', email: '', role: 'SUPPORT' });
                setErrors({});
                setOpen(true);
              }}
            >
              <PlusIcon aria-hidden />
              Add admin
            </Button>
          }
        />
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last sign-in</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {admins.data.map((a) => {
                const self = a.id === me?.id;
                return (
                  <TableRow key={a.id}>
                    <TableCell>
                      <span className="block font-medium">
                        {a.name}
                        {self && <span className="ml-2 text-xs text-muted-foreground">(you)</span>}
                      </span>
                      <span className="text-xs text-muted-foreground">{a.email}</span>
                    </TableCell>
                    <TableCell>
                      <Select
                        value={a.role}
                        disabled={self || update.isPending}
                        onValueChange={(v) => change(a, { role: v as AdminRole })}
                      >
                        <SelectTrigger className="w-36" aria-label={`Role of ${a.name}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {ADMIN_ROLES.map((r) => (
                            <SelectItem key={r} value={r}>
                              {ROLE_LABELS[r]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>
                      <StatusBadge size="sm" status={a.status} />
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                      {formatDateTime(a.lastLoginAt)}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <Button variant="ghost" size="sm" onClick={() => setResetting(a)}>
                        <KeyRoundIcon aria-hidden />
                        Reset password
                      </Button>
                      {!self && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            change(a, { status: a.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' })
                          }
                        >
                          {a.status === 'ACTIVE' ? 'Turn off' : 'Turn on'}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </div>

      <ResponsiveDialog
        open={open}
        onOpenChange={(o) => !invite.isPending && setOpen(o)}
        title="Add an admin"
        description="They get a password to sign in with, shown once."
        closeLabel="Close"
        footer={
          <Button loading={invite.isPending} onClick={submit}>
            Add admin
          </Button>
        }
      >
        <div className="grid gap-4">
          <Field label="Name" error={errors.name}>
            {(id) => (
              <Input
                id={id}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            )}
          </Field>
          <Field label="Email" error={errors.email}>
            {(id) => (
              <Input
                id={id}
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            )}
          </Field>
          <Field label="Role" hint={ROLE_HINTS[form.role]} error={errors.role}>
            {(id) => (
              <Select
                value={form.role}
                onValueChange={(v) => setForm({ ...form, role: v as AdminRole })}
              >
                <SelectTrigger id={id} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ADMIN_ROLES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        </div>
      </ResponsiveDialog>

      <ConfirmDialog
        open={!!resetting}
        onOpenChange={(o) => !o && setResetting(null)}
        title={`Reset the password of ${resetting?.name ?? ''}?`}
        description="Their current password stops working at once."
        confirmLabel="Reset password"
        cancelLabel="Cancel"
        destructive
        loading={reset.isPending}
        onConfirm={() =>
          resetting &&
          reset.mutate(resetting.id, {
            onSuccess: (c) => {
              setResetting(null);
              setSecret({
                title: 'New admin password',
                items: [
                  { label: 'Email', value: c.email },
                  { label: 'Password', value: c.password },
                ],
              });
            },
            onError: (e) => toast.error(adminErrorText(e)),
          })
        }
      />
      <OneTimeSecretDialog secret={secret} onClose={() => setSecret(null)} />
    </Screen>
  );
}
