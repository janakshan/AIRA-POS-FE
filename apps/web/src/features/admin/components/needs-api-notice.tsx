import { NeedsApiBadge } from '@/components/needs-api';
import { type Capability, CAPABILITY_ENDPOINTS } from '@/lib/integration';

/** A section the connected server can't fill yet (real mode), naming the missing endpoint. */
export function NeedsApiNotice({ capability, text }: { capability: Capability; text: string }) {
  return (
    <div className="flex flex-wrap items-start gap-2 rounded-md border border-dashed p-3 text-sm text-muted-foreground">
      <NeedsApiBadge />
      <p className="min-w-0 flex-1">
        {text}{' '}
        <code className="font-mono text-xs">{CAPABILITY_ENDPOINTS[capability].join(' · ')}</code>
      </p>
    </div>
  );
}
