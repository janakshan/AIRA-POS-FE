import type { AdminTenantDetail } from '@rbp/types';
import {
  Alert,
  Button,
  ResponsiveDialog,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  toast,
} from '@rbp/ui';
import { supportSessionSchema, toFieldErrors } from '@rbp/validation';
import { useState } from 'react';
import { useStartSupportSession } from '../api/queries';
import { adminErrorText } from '../lib/error-text';
import { Field } from './field';

type User = AdminTenantDetail['users'][number];

/** Hash payload for /support-session (UTF-8 safe base64). */
const encode = (value: unknown) => btoa(unescape(encodeURIComponent(JSON.stringify(value))));

/** ADM support sign-in: why, for how long, then a new tab signed in as that user. */
export function SupportSessionDialog({
  tenant,
  user,
  onClose,
}: {
  tenant: AdminTenantDetail;
  user: User | null;
  onClose: () => void;
}) {
  const start = useStartSupportSession(tenant.id);
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState('30');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<string | null>(null);
  if ((user?.id ?? null) !== shown) {
    setShown(user?.id ?? null);
    setReason('');
    setMinutes('30');
    setErrors({});
  }

  const submit = () => {
    if (!user) return;
    const parsed = supportSessionSchema.safeParse({
      tenantUserId: user.id,
      reason,
      minutes: Number(minutes),
    });
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    // Open the tab now, while the click still counts as a user action (popup blockers).
    const tab = window.open('about:blank', '_blank');
    start.mutate(parsed.data, {
      onSuccess: (session) => {
        const url = `/support-session#s=${encodeURIComponent(encode(session))}`;
        if (tab) tab.location.href = url;
        else window.location.href = url;
        toast.success(`Support session as ${user.name} opened in a new tab`);
        onClose();
      },
      onError: (e) => {
        tab?.close();
        toast.error(adminErrorText(e));
      },
    });
  };

  return (
    <ResponsiveDialog
      open={!!user}
      onOpenChange={(o) => !o && !start.isPending && onClose()}
      title={`Sign in as ${user?.name ?? ''}`}
      description="A new tab opens signed in as this user, with a banner showing it's a support session. It ends by itself."
      closeLabel="Close"
      footer={
        <Button loading={start.isPending} onClick={submit}>
          Open support session
        </Button>
      }
    >
      <div className="grid gap-4">
        <Alert tone="warning">
          Everything you do is done as {user?.name}: sales, voids and changes count as theirs, and
          the session is in the activity log. It replaces any other sign-in in this browser.
        </Alert>
        <Field label="Reason" hint="Recorded in the activity log" error={errors.reason}>
          {(id) => (
            <Textarea
              id={id}
              rows={2}
              maxLength={200}
              value={reason}
              placeholder="e.g. Owner asked for help setting up the Quick Pad"
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </Field>
        <Field label="Ends after" error={errors.minutes}>
          {(id) => (
            <Select value={minutes} onValueChange={setMinutes}>
              <SelectTrigger id={id} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {['15', '30', '60'].map((m) => (
                  <SelectItem key={m} value={m}>
                    {m} minutes
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
      </div>
    </ResponsiveDialog>
  );
}
