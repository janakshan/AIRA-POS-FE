import type { AdminLocationInput, AdminTenantDetail, DeviceType } from '@rbp/types';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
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
import { adminDeviceSchema, tenantLocationSchema, toFieldErrors } from '@rbp/validation';
import {
  BanIcon,
  KeyRoundIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  UnlinkIcon,
  UnlockIcon,
} from 'lucide-react';
import { supports } from '@/lib/integration';
import { useState } from 'react';
import { NeedsApi } from '@/components/needs-api';
import {
  useAddTenantDevice,
  useAddTenantLocation,
  useAdminCan,
  useDeviceAction,
  useReissueDeviceCode,
  useUpdateDevice,
} from '../api/queries';
import { EditLocationDialog } from './edit-location-dialog';
import { DEVICE_TYPES, emptyDraft } from '../lib/draft';
import { adminErrorText, serverFieldErrors } from '../lib/error-text';
import { formatDateTime, humanize } from '../lib/format';
import { Field } from './field';
import { type LocationDraft, LocationFields } from './location-fields';
import type { OneTimeSecret } from './one-time-secret-dialog';

const newLocation = (): LocationDraft => ({ ...emptyDraft().location, code: '', name: '' });

/** ADM-004 Locations & devices: add either on the tenant's behalf, re-issue activation codes. */
export function TenantLocationsTab({
  tenant,
  onSecret,
}: {
  tenant: AdminTenantDetail;
  onSecret: (secret: OneTimeSecret) => void;
}) {
  const addLocation = useAddTenantLocation(tenant.id);
  const addDevice = useAddTenantDevice(tenant.id);
  const reissue = useReissueDeviceCode(tenant.id);
  const canEdit = useAdminCan('tenants.edit');
  const canDevices = useAdminCan('devices.manage');

  const [locationOpen, setLocationOpen] = useState(false);
  const [location, setLocation] = useState<LocationDraft>(newLocation);
  const [deviceOpen, setDeviceOpen] = useState(false);
  const [device, setDevice] = useState<{ name: string; type: DeviceType; locationId: string }>({
    name: '',
    type: 'POS_TERMINAL',
    locationId: '',
  });
  const [reissueId, setReissueId] = useState<string | null>(null);
  const [unpairId, setUnpairId] = useState<string | null>(null);
  const [editLocation, setEditLocation] = useState<AdminTenantDetail['locations'][number] | null>(
    null,
  );
  const [editDevice, setEditDevice] = useState<{
    id: string;
    name: string;
    locationId: string;
  } | null>(null);
  const updateDevice = useUpdateDevice(tenant.id);
  const deviceAction = useDeviceAction(tenant.id);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const atLocationLimit =
    tenant.limits.locations !== undefined &&
    (tenant.usage.locations ?? 0) >= tenant.limits.locations;
  const atDeviceLimit =
    tenant.limits.devices !== undefined && (tenant.usage.devices ?? 0) >= tenant.limits.devices;
  const activeLocations = tenant.locations.filter((l) => l.isActive);
  const reissuing = tenant.devices.find((d) => d.id === reissueId);

  const submitLocation = () => {
    const parsed = tenantLocationSchema.safeParse({
      ...location,
      serviceChargeBps: location.serviceChargeBps ?? Number.NaN,
      taxRateBps: location.taxRateBps ?? Number.NaN,
    });
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    addLocation.mutate(parsed.data as AdminLocationInput, {
      onSuccess: () => {
        toast.success(`${parsed.data.name} added`);
        setLocationOpen(false);
      },
      onError: (e) => {
        setErrors(serverFieldErrors(e));
        toast.error(adminErrorText(e));
      },
    });
  };

  const submitDevice = () => {
    const parsed = adminDeviceSchema.safeParse(device);
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    addDevice.mutate(parsed.data, {
      onSuccess: (d) => {
        setDeviceOpen(false);
        onSecret({
          title: `${d.name} added`,
          description: 'Enter this code on the device to pair it with the business.',
          items: [{ label: 'Activation code', value: d.activationCode }],
        });
      },
      onError: (e) => {
        setErrors(serverFieldErrors(e));
        toast.error(adminErrorText(e));
      },
    });
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center gap-2">
          <CardTitle className="mr-auto text-base">
            Locations{' '}
            <span className="text-sm font-normal text-muted-foreground">
              {tenant.usage.locations ?? '—'} / {tenant.limits.locations ?? '—'}
            </span>
          </CardTitle>
          <NeedsApi capability="adminAddLocation">
            <Button
              variant="outline"
              size="sm"
              disabled={!canEdit || atLocationLimit}
              title={
                atLocationLimit ? 'At the location limit: raise it on the Plan tab' : undefined
              }
              onClick={() => {
                setLocation(newLocation());
                setErrors({});
                setLocationOpen(true);
              }}
            >
              <PlusIcon aria-hidden />
              Add location
            </Button>
          </NeedsApi>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Address</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-12">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tenant.locations.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="font-mono text-sm">{l.code}</TableCell>
                  <TableCell className="font-medium">{l.name}</TableCell>
                  <TableCell>{humanize(l.type)}</TableCell>
                  <TableCell className="max-w-64 truncate text-sm text-muted-foreground">
                    {l.address.replace(/\n/g, ', ') || '—'}
                  </TableCell>
                  <TableCell>
                    <StatusBadge size="sm" status={l.isActive ? 'ACTIVE' : 'INACTIVE'} />
                  </TableCell>
                  <TableCell className="text-right">
                    {canEdit && (
                      <NeedsApi capability="adminUsers">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Edit ${l.name}`}
                          onClick={() => setEditLocation(l)}
                        >
                          <PencilIcon aria-hidden />
                        </Button>
                      </NeedsApi>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {atLocationLimit && (
            <p className="pt-2 text-xs text-muted-foreground">
              At the location limit. Raise it on the Plan tab to add another.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center gap-2">
          <CardTitle className="mr-auto text-base">
            Devices{' '}
            <span className="text-sm font-normal text-muted-foreground">
              {tenant.usage.devices ?? '—'} / {tenant.limits.devices ?? '—'}
            </span>
          </CardTitle>
          <NeedsApi capability="adminAddDevice">
            <Button
              variant="outline"
              size="sm"
              disabled={!canDevices || atDeviceLimit || activeLocations.length === 0}
              onClick={() => {
                setDevice({
                  name: `POS Terminal ${tenant.devices.length + 1}`,
                  type: 'POS_TERMINAL',
                  locationId: activeLocations[0]?.id ?? '',
                });
                setErrors({});
                setDeviceOpen(true);
              }}
            >
              <PlusIcon aria-hidden />
              Add device
            </Button>
          </NeedsApi>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {tenant.devices.length === 0 ? (
            <p className="text-sm text-muted-foreground">No devices.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Last seen</TableHead>
                  <TableHead className="w-12">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tenant.devices.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell className="font-medium">{d.name}</TableCell>
                    <TableCell>{humanize(d.type)}</TableCell>
                    <TableCell>{d.locationName || '—'}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {d.blocked ? (
                          <StatusBadge size="sm" tone="danger">
                            Blocked
                          </StatusBadge>
                        ) : !d.isActive ? (
                          <StatusBadge size="sm" tone="neutral">
                            Turned off
                          </StatusBadge>
                        ) : (
                          <StatusBadge size="sm" tone={d.paired ? 'success' : 'warning'}>
                            {d.paired ? 'Paired' : 'Waiting for code'}
                          </StatusBadge>
                        )}
                        {d.pinLockedUntil && (
                          <StatusBadge size="sm" tone="danger">
                            PIN locked
                          </StatusBadge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                      {d.lastSeenAt ? formatDateTime(d.lastSeenAt) : 'Never'}
                    </TableCell>
                    <TableCell className="text-right">
                      {canDevices && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Actions for ${d.name}`}
                            >
                              <MoreHorizontalIcon aria-hidden />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              disabled={!supports('adminDevices')}
                              onSelect={() => {
                                setErrors({});
                                setEditDevice({ id: d.id, name: d.name, locationId: d.locationId });
                              }}
                            >
                              <PencilIcon />
                              Rename or move
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={!supports('adminDeviceCode')}
                              onSelect={() => setReissueId(d.id)}
                            >
                              <KeyRoundIcon />
                              New activation code
                            </DropdownMenuItem>
                            {d.pinLockedUntil && (
                              <DropdownMenuItem
                                disabled={!supports('adminDevices')}
                                onSelect={() =>
                                  deviceAction.mutate(
                                    { deviceId: d.id, action: 'clear-pin-lock' },
                                    {
                                      onSuccess: () =>
                                        toast.success(`PIN lockout cleared on ${d.name}`),
                                      onError: (e) => toast.error(adminErrorText(e)),
                                    },
                                  )
                                }
                              >
                                <UnlockIcon />
                                Clear PIN lockout
                              </DropdownMenuItem>
                            )}
                            {d.paired && (
                              <DropdownMenuItem
                                disabled={!supports('adminDevices')}
                                onSelect={() =>
                                  deviceAction.mutate(
                                    { deviceId: d.id, action: 'resnapshot' },
                                    {
                                      onSuccess: () =>
                                        toast.success(
                                          `${d.name} takes a new copy at its next contact`,
                                        ),
                                      onError: (e) => toast.error(adminErrorText(e)),
                                    },
                                  )
                                }
                              >
                                <RefreshCwIcon />
                                New offline copy
                              </DropdownMenuItem>
                            )}
                            {d.paired && (
                              <DropdownMenuItem
                                disabled={!supports('adminDevices')}
                                onSelect={() => setUnpairId(d.id)}
                              >
                                <UnlinkIcon />
                                Unpair
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              variant={d.blocked ? 'default' : 'destructive'}
                              disabled={!supports('adminDevices')}
                              onSelect={() =>
                                updateDevice.mutate(
                                  { deviceId: d.id, patch: { blocked: !d.blocked } },
                                  {
                                    onSuccess: () =>
                                      toast.success(
                                        d.blocked ? `${d.name} unblocked` : `${d.name} blocked`,
                                      ),
                                    onError: (e) => toast.error(adminErrorText(e)),
                                  },
                                )
                              }
                            >
                              <BanIcon />
                              {d.blocked ? 'Unblock device' : 'Block device'}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {atDeviceLimit && (
            <p className="pt-2 text-xs text-muted-foreground">
              At the device limit. Raise it on the Plan tab to add another.
            </p>
          )}
        </CardContent>
      </Card>

      <ResponsiveDialog
        open={locationOpen}
        onOpenChange={(o) => !addLocation.isPending && setLocationOpen(o)}
        title={`Add a location to ${tenant.name}`}
        description="It gets its own POS settings and an empty Quick Pad. The owner can work there straight away."
        closeLabel="Close"
        size="lg"
        footer={
          <Button loading={addLocation.isPending} onClick={submitLocation}>
            Add location
          </Button>
        }
      >
        <LocationFields
          value={location}
          set={(p) => setLocation({ ...location, ...p })}
          errors={errors}
          prefix=""
        />
      </ResponsiveDialog>

      <ResponsiveDialog
        open={deviceOpen}
        onOpenChange={(o) => !addDevice.isPending && setDeviceOpen(o)}
        title={`Add a device to ${tenant.name}`}
        description="You get a 6-digit activation code to enter on the device."
        closeLabel="Close"
        footer={
          <Button loading={addDevice.isPending} onClick={submitDevice}>
            Add device
          </Button>
        }
      >
        <div className="grid gap-4">
          <Field label="Device name" error={errors.name}>
            {(id) => (
              <Input
                id={id}
                value={device.name}
                onChange={(e) => setDevice({ ...device, name: e.target.value })}
              />
            )}
          </Field>
          <Field label="Type" error={errors.type}>
            {(id) => (
              <Select
                value={device.type}
                onValueChange={(v) => setDevice({ ...device, type: v as DeviceType })}
              >
                <SelectTrigger id={id} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DEVICE_TYPES.map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          <Field label="Location" error={errors.locationId}>
            {(id) => (
              <Select
                value={device.locationId}
                onValueChange={(v) => setDevice({ ...device, locationId: v })}
              >
                <SelectTrigger id={id} className="w-full">
                  <SelectValue placeholder="Pick a location" />
                </SelectTrigger>
                <SelectContent>
                  {activeLocations.map((l) => (
                    <SelectItem key={l.id} value={l.id}>
                      {l.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        </div>
      </ResponsiveDialog>

      <EditLocationDialog
        tenantId={tenant.id}
        location={editLocation}
        onClose={() => setEditLocation(null)}
      />

      <ResponsiveDialog
        open={!!editDevice}
        onOpenChange={(o) => !o && !updateDevice.isPending && setEditDevice(null)}
        title="Rename or move device"
        closeLabel="Close"
        footer={
          <Button
            loading={updateDevice.isPending}
            onClick={() =>
              editDevice &&
              updateDevice.mutate(
                {
                  deviceId: editDevice.id,
                  patch: { name: editDevice.name, locationId: editDevice.locationId },
                },
                {
                  onSuccess: () => {
                    toast.success('Device saved');
                    setEditDevice(null);
                  },
                  onError: (e) => {
                    setErrors(serverFieldErrors(e));
                    toast.error(adminErrorText(e));
                  },
                },
              )
            }
          >
            Save
          </Button>
        }
      >
        {editDevice && (
          <div className="grid gap-4">
            <Field label="Device name" error={errors.name}>
              {(id) => (
                <Input
                  id={id}
                  value={editDevice.name}
                  onChange={(e) => setEditDevice({ ...editDevice, name: e.target.value })}
                />
              )}
            </Field>
            <Field
              label="Location"
              hint="Moving a device signs the till out there"
              error={errors.locationId}
            >
              {(id) => (
                <Select
                  value={editDevice.locationId}
                  onValueChange={(v) => setEditDevice({ ...editDevice, locationId: v })}
                >
                  <SelectTrigger id={id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {activeLocations.map((l) => (
                      <SelectItem key={l.id} value={l.id}>
                        {l.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
          </div>
        )}
      </ResponsiveDialog>

      <ConfirmDialog
        open={!!unpairId}
        onOpenChange={(o) => !o && setUnpairId(null)}
        title="Unpair this device?"
        description="It has to be activated again with a new code before it can be used. Use it for a lost or replaced device."
        confirmLabel="Unpair"
        cancelLabel="Cancel"
        destructive
        loading={deviceAction.isPending}
        onConfirm={() =>
          unpairId &&
          deviceAction.mutate(
            { deviceId: unpairId, action: 'unpair' },
            {
              onSuccess: () => {
                setUnpairId(null);
                toast.success('Device unpaired');
              },
              onError: (e) => toast.error(adminErrorText(e)),
            },
          )
        }
      />

      <ConfirmDialog
        open={!!reissuing}
        onOpenChange={(o) => !o && setReissueId(null)}
        title={`New activation code for ${reissuing?.name ?? 'this device'}?`}
        description="The device is unpaired and has to be activated again with the new code."
        confirmLabel="Issue new code"
        cancelLabel="Cancel"
        destructive
        loading={reissue.isPending}
        onConfirm={() => {
          if (!reissuing) return;
          reissue.mutate(reissuing.id, {
            onSuccess: (d) => {
              setReissueId(null);
              onSecret({
                title: `New code for ${d.name || reissuing.name}`,
                description: 'Enter this code on the device to pair it again.',
                items: [{ label: 'Activation code', value: d.activationCode }],
              });
            },
            onError: (e) => toast.error(adminErrorText(e)),
          });
        }}
      />
    </div>
  );
}
