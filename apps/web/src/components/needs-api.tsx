import { StatusBadge, Tooltip, TooltipContent, TooltipTrigger } from '@rbp/ui';
import { cn } from '@rbp/utils';
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CAPABILITY_ENDPOINTS,
  supports,
  useOnlyConnected,
  type Capability,
} from '@/lib/integration';

/** Small marker for anything the connected backend can't serve yet. */
export function NeedsApiBadge({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <StatusBadge tone="warning" size="sm" hideIcon className={cn('shrink-0', className)}>
      {t('needsApi.badge')}
    </StatusBadge>
  );
}

/**
 * Wraps an action (usually a Button). When the backend can't serve `capability` the action stays
 * visible but disabled, with a badge and a tooltip naming the missing endpoint — or is left out
 * when only connected modules are wanted (Settings → API integration).
 */
export function NeedsApi({
  capability,
  className,
  children,
}: {
  capability: Capability;
  className?: string;
  children: ReactElement<{ disabled?: boolean; onClick?: unknown }>;
}) {
  const onlyConnected = useOnlyConnected();
  if (supports(capability)) return children;
  if (onlyConnected) return null;
  return (
    <NeedsApiDisabled endpoints={CAPABILITY_ENDPOINTS[capability]} className={className}>
      {children}
    </NeedsApiDisabled>
  );
}

/** The disabled presentation, also used for links to screens that aren't connected. */
export function NeedsApiDisabled({
  endpoints,
  className,
  children,
}: {
  endpoints?: string[];
  className?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const disabled = isValidElement<{ disabled?: boolean; onClick?: unknown }>(children)
    ? cloneElement(children, { disabled: true, onClick: undefined })
    : children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          aria-disabled="true"
          data-needs-api=""
          className={cn('relative inline-flex cursor-not-allowed', className)}
        >
          {disabled}
          <NeedsApiBadge className="pointer-events-none absolute -top-2 -right-2 z-10" />
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        <p>{t('needsApi.tooltip')}</p>
        {endpoints?.length ? (
          <p className="mt-1 font-mono text-xs opacity-80">{endpoints.join(' · ')}</p>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}
