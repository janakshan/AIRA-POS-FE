import { Alert, Button, ResponsiveDialog } from '@rbp/ui';
import { Secret } from './secret';

export interface OneTimeSecret {
  title: string;
  description?: string;
  items: { label: string; value: string }[];
}

/** Shows a password or activation code that the server never returns again. */
export function OneTimeSecretDialog({
  secret,
  onClose,
}: {
  secret: OneTimeSecret | null;
  onClose: () => void;
}) {
  return (
    <ResponsiveDialog
      open={!!secret}
      onOpenChange={(open) => !open && onClose()}
      title={secret?.title ?? ''}
      description={secret?.description}
      closeLabel="Close"
      footer={
        <Button className="w-full sm:w-auto" onClick={onClose}>
          I've saved it
        </Button>
      }
    >
      <div className="space-y-3">
        <Alert tone="warning">Shown once — copy it now. It can't be shown again.</Alert>
        {secret?.items.map((i) => (
          <Secret key={i.label} label={i.label} value={i.value} />
        ))}
      </div>
    </ResponsiveDialog>
  );
}
