import { Button } from '@rbp/ui';
import { CopyIcon } from 'lucide-react';
import { copyText } from '../lib/copy-text';

/** A one-time value (password, activation code) with a copy button. */
export function Secret({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-3 rounded-md border bg-muted/40 px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="font-mono text-base break-all">{value}</p>
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="print:hidden"
        aria-label={`Copy ${label}`}
        onClick={() => copyText(value, label)}
      >
        <CopyIcon aria-hidden />
      </Button>
    </div>
  );
}
