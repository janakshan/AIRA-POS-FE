import type { AdminTenantDetail } from '@rbp/types';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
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
import { adminUserSchema, toFieldErrors } from '@rbp/validation';
import {
  CrownIcon,
  KeyRoundIcon,
  LifeBuoyIcon,
  LogOutIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
  ShieldIcon,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { NeedsApi } from '@/components/needs-api';
import { supports } from '@/lib/integration';
import {
  useAddUser,
  useAdminCan,
  useSignOutAll,
  useUpdateUser,
  useUserAction,
} from '../api/queries';
import { adminErrorText, serverFieldErrors } from '../lib/error-text';
import { formatDateTime } from '../lib/format';
import { Field } from './field';
import type { OneTimeSecret } from './one-time-secret-dialog';
import { SupportSessionDialog } from './support-session-dialog';

type User = AdminTenantDetail['users'][number];
type Action = 'reset-password' | 'reset-pin' | 'sign-out' | 'make-owner';

const CONFIRM: Record<Action, { title: (u: User) => string; body: string; label: string }> = {
  'reset-password': {
    title: (u) => `Reset the password of ${u.name}?`,
    body: 'Their current password stops working and they are signed out everywhere. You see the new one once.',
    label: 'Reset password',
  },
  'reset-pin': {
    title: (u) => `Give ${u.name} a new PIN?`,
    body: 'Their current PIN stops working for approvals on the till. You see the new one once.',
    label: 'Reset PIN',
  },
  'sign-out': {
    title: (u) => `Sign ${u.name} out everywhere?`,
    body: 'Every device they are signed in on goes back to the sign-in screen on its next request.',
    label: 'Sign out',
  },
  'make-owner': {
    title: (u) => `Make ${u.name} the owner?`,
    body: 'They get full access to the business. The current owner becomes a manager.',
    label: 'Make owner',
  },
};

interface UserForm {
  name: string;
  email: string;
  roleId: string;
  locationIds: string[];
  pin: string;
  password: string;
}

/** ADM-004 Users: every login at the business, managed remotely. */
export function TenantUsersTab({
  tenant: t,
  onSecret,
}: {
  tenant: AdminTenantDetail;
  onSecret: (s: OneTimeSecret) => void;
}) {
  const can = useAdminCan('users.manage');
  const canSupport = useAdminCan('support.session') && supports('adminSupport');
  const [supportUser, setSupportUser] = useState<User | null>(null);
  const add = useAddUser(t.id);
  const update = useUpdateUser(t.id);
  const action = useUserAction(t.id);
  const signOutAll = useSignOutAll(t.id);
  const roles = (t.roles ?? []).filter((r) => r.code !== 'OWNER');
  const [form, setForm] = useState<UserForm | null>(null);
  const [editing, setEditing] = useState<User | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<{ user: User; action: Action } | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const atLimit = t.limits.users !== undefined && (t.usage.users ?? 0) >= t.limits.users;

  const openAdd = () => {
    setEditing(null);
    setErrors({});
    setForm({
      name: '',
      email: '',
      roleId: roles[0]?.id ?? '',
      locationIds: [],
      pin: '',
      password: '',
    });
  };
  const openEdit = (u: User) => {
    setEditing(u);
    setErrors({});
    setForm({
      name: u.name,
      email: u.email,
      roleId: u.roleId ?? '',
      locationIds: u.locationIds ?? [],
      pin: '',
      password: '',
    });
  };

  const fail = (e: unknown) => {
    setErrors(serverFieldErrors(e));
    toast.error(adminErrorText(e));
  };

  const save = () => {
    if (!form) return;
    if (editing) {
      update.mutate(
        {
          userId: editing.id,
          patch: {
            ...(editing.isOwner ? {} : { roleId: form.roleId }),
            locationIds: form.locationIds,
          },
        },
        {
          onSuccess: () => {
            toast.success(`${editing.name} updated`);
            setForm(null);
          },
          onError: fail,
        },
      );
      return;
    }
    const parsed = adminUserSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    add.mutate(parsed.data, {
      onSuccess: (secret) => {
        setForm(null);
        onSecret({
          title: `${parsed.data.name} can now sign in`,
          description: 'Hand these over in person or by a private message.',
          items: [
            { label: 'Email', value: parsed.data.email },
            ...(secret.password ? [{ label: 'Password', value: secret.password }] : []),
            { label: 'Approval PIN', value: parsed.data.pin },
          ],
        });
      },
      onError: fail,
    });
  };

  const run = () => {
    if (!confirm) return;
    const { user, action: kind } = confirm;
    action.mutate(
      { userId: user.id, action: kind },
      {
        onSuccess: (secret) => {
          setConfirm(null);
          if (secret?.password)
            onSecret({
              title: `New password for ${user.name}`,
              items: [
                { label: 'Email', value: secret.email ?? user.email },
                { label: 'Password', value: secret.password },
              ],
            });
          else if (secret?.pin)
            onSecret({
              title: `New PIN for ${user.name}`,
              items: [{ label: 'Approval PIN', value: secret.pin }],
            });
          else
            toast.success(
              kind === 'sign-out' ? `${user.name} signed out` : `${user.name} is now the owner`,
            );
        },
        onError: (e) => toast.error(adminErrorText(e)),
      },
    );
  };

  const toggle = (u: User) =>
    update.mutate(
      { userId: u.id, patch: { status: u.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' } },
      {
        onSuccess: () =>
          toast.success(u.status === 'ACTIVE' ? `${u.name} turned off` : `${u.name} turned on`),
        onError: (e) => toast.error(adminErrorText(e)),
      },
    );

  const item = (icon: ReactNode, label: string, onSelect: () => void, destructive = false) => (
    <DropdownMenuItem variant={destructive ? 'destructive' : 'default'} onSelect={onSelect}>
      {icon}
      {label}
    </DropdownMenuItem>
  );
  const locationName = (id: string) => t.locations.find((l) => l.id === id)?.name ?? id;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center gap-2">
        <CardTitle className="mr-auto text-base">
          Users{' '}
          <span className="text-sm font-normal text-muted-foreground">
            {t.usage.users ?? '—'} / {t.limits.users ?? '—'}
          </span>
        </CardTitle>
        <NeedsApi capability="adminUsers">
          <Button variant="outline" size="sm" disabled={!can} onClick={() => setConfirmAll(true)}>
            <LogOutIcon aria-hidden />
            Sign out everyone
          </Button>
        </NeedsApi>
        <NeedsApi capability="adminUsers">
          <Button size="sm" disabled={!can || atLimit} onClick={openAdd}>
            <PlusIcon aria-hidden />
            Add user
          </Button>
        </NeedsApi>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Locations</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Last sign-in</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {t.users.map((u) => (
              <TableRow key={u.id}>
                <TableCell>
                  <span className="flex items-center gap-1.5 font-medium">
                    {u.name}
                    {u.isOwner && (
                      <CrownIcon className="size-3.5 text-amber-500" aria-label="Owner" />
                    )}
                  </span>
                  <span className="text-xs text-muted-foreground">{u.email}</span>
                </TableCell>
                <TableCell className="text-sm">{u.roleName}</TableCell>
                <TableCell className="max-w-48 truncate text-sm text-muted-foreground">
                  {u.locationIds?.length ? u.locationIds.map(locationName).join(', ') : 'All'}
                </TableCell>
                <TableCell>
                  <StatusBadge size="sm" status={u.status} />
                </TableCell>
                <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                  {formatDateTime(u.lastLoginAt)}
                </TableCell>
                <TableCell className="text-right">
                  {(can || canSupport) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" aria-label={`Actions for ${u.name}`}>
                          <MoreHorizontalIcon aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {canSupport &&
                          u.status === 'ACTIVE' &&
                          t.status !== 'SUSPENDED' &&
                          item(<LifeBuoyIcon />, 'Sign in as this user', () => setSupportUser(u))}
                        {canSupport && can && <DropdownMenuSeparator />}
                        {can && (
                          <>
                            {item(<PencilIcon />, 'Change role or locations', () => openEdit(u))}
                            {item(<KeyRoundIcon />, 'Reset password', () =>
                              setConfirm({ user: u, action: 'reset-password' }),
                            )}
                            {item(<ShieldIcon />, 'Reset PIN', () =>
                              setConfirm({ user: u, action: 'reset-pin' }),
                            )}
                            {item(<LogOutIcon />, 'Sign out everywhere', () =>
                              setConfirm({ user: u, action: 'sign-out' }),
                            )}
                            {!u.isOwner &&
                              u.status === 'ACTIVE' &&
                              item(<CrownIcon />, 'Make owner', () =>
                                setConfirm({ user: u, action: 'make-owner' }),
                              )}
                            {!u.isOwner && (
                              <>
                                <DropdownMenuSeparator />
                                {item(
                                  <PowerIcon />,
                                  u.status === 'ACTIVE' ? 'Turn off sign-in' : 'Turn on sign-in',
                                  () => toggle(u),
                                  u.status === 'ACTIVE',
                                )}
                              </>
                            )}
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {atLimit && (
          <p className="pt-2 text-xs text-muted-foreground">
            At the user limit. Raise it on the Plan tab to add another.
          </p>
        )}
      </CardContent>

      <ResponsiveDialog
        open={!!form}
        onOpenChange={(o) => !o && !add.isPending && !update.isPending && setForm(null)}
        title={editing ? `Change ${editing.name}` : `Add a user to ${t.name}`}
        description={
          editing
            ? undefined
            : 'They get a sign-in and an approval PIN. The password is shown once.'
        }
        closeLabel="Close"
        footer={
          <Button loading={add.isPending || update.isPending} onClick={save}>
            {editing ? 'Save' : 'Add user'}
          </Button>
        }
      >
        {form && (
          <div className="grid gap-4 sm:grid-cols-2">
            {!editing && (
              <>
                <Field label="Name" error={errors.name}>
                  {(id) => (
                    <Input
                      id={id}
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                    />
                  )}
                </Field>
                <Field label="Email (sign-in)" error={errors.email}>
                  {(id) => (
                    <Input
                      id={id}
                      type="email"
                      autoComplete="off"
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                    />
                  )}
                </Field>
              </>
            )}
            <Field label="Role" error={errors.roleId} wide={!!editing}>
              {(id) =>
                editing?.isOwner ? (
                  <p id={id} className="text-sm text-muted-foreground">
                    Owner. Make someone else the owner to change this.
                  </p>
                ) : (
                  <Select
                    value={form.roleId}
                    onValueChange={(v) => setForm({ ...form, roleId: v })}
                  >
                    <SelectTrigger id={id} className="w-full">
                      <SelectValue placeholder="Pick a role" />
                    </SelectTrigger>
                    <SelectContent>
                      {roles.map((r) => (
                        <SelectItem key={r.id} value={r.id}>
                          {r.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )
              }
            </Field>
            {!editing && (
              <Field
                label="Approval PIN"
                hint="4–6 digits, unique at this business"
                error={errors.pin}
              >
                {(id) => (
                  <Input
                    id={id}
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={6}
                    value={form.pin}
                    onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '') })}
                  />
                )}
              </Field>
            )}
            <div className="space-y-1.5 sm:col-span-2">
              <p className="text-sm font-medium">Locations</p>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {t.locations
                  .filter((l) => l.isActive)
                  .map((l) => (
                    <label key={l.id} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={form.locationIds.includes(l.id)}
                        onCheckedChange={(on) =>
                          setForm({
                            ...form,
                            locationIds: on
                              ? [...form.locationIds, l.id]
                              : form.locationIds.filter((x) => x !== l.id),
                          })
                        }
                      />
                      {l.name}
                    </label>
                  ))}
              </div>
              <p className="text-xs text-muted-foreground">None ticked = every location.</p>
              {errors.locationIds && (
                <p className="text-xs text-status-danger-fg" role="alert">
                  {errors.locationIds}
                </p>
              )}
            </div>
            {!editing && (
              <Field
                label="Password"
                hint="Leave empty to generate one"
                error={errors.password}
                wide
              >
                {(id) => (
                  <Input
                    id={id}
                    type="password"
                    autoComplete="new-password"
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                  />
                )}
              </Field>
            )}
          </div>
        )}
      </ResponsiveDialog>

      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm ? CONFIRM[confirm.action].title(confirm.user) : ''}
        description={confirm ? CONFIRM[confirm.action].body : ''}
        confirmLabel={confirm ? CONFIRM[confirm.action].label : ''}
        cancelLabel="Cancel"
        destructive={confirm?.action !== 'make-owner'}
        loading={action.isPending}
        onConfirm={run}
      />
      <SupportSessionDialog tenant={t} user={supportUser} onClose={() => setSupportUser(null)} />
      <ConfirmDialog
        open={confirmAll}
        onOpenChange={setConfirmAll}
        title={`Sign out everyone at ${t.name}?`}
        description="Every user goes back to the sign-in screen on their next request. Use it after a lost device or a leaked password."
        confirmLabel="Sign out everyone"
        cancelLabel="Cancel"
        destructive
        loading={signOutAll.isPending}
        onConfirm={() =>
          signOutAll.mutate(undefined, {
            onSuccess: () => {
              setConfirmAll(false);
              toast.success('Everyone was signed out');
            },
            onError: (e) => toast.error(adminErrorText(e)),
          })
        }
      />
    </Card>
  );
}
