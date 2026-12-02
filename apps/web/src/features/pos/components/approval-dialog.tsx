import { isApiError } from '@rbp/api-client';
import { type PreparedDisposition, SENSITIVE_ACTIONS } from '@rbp/types';
import { cn } from '@rbp/utils';
import { PinKeypad, RadioCard, RadioGroup, ResponsiveDialog } from '@rbp/ui';
import { PIN_LENGTH, reasonSelectionSchema } from '@rbp/validation';
import {
  ArrowRightIcon,
  ChefHatIcon,
  Loader2Icon,
  RecycleIcon,
  Trash2Icon,
  UtensilsIcon,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TouchInput } from '@/components/touch-typing';
import { useErrorMessage } from '@/components/use-error-message';
import { useReasons } from '@/features/audit/api/queries';
import { useVerifyEmployee } from '@/features/auth/api/queries';
import { useAccess } from '@/features/auth/hooks/use-access';
import { sensitiveActionLabel } from '@/features/auth/lib/sensitive-action-label';
import { WhoAteIt } from '@/features/staff/components/who-ate-it';
import { useSessionStore } from '@/stores/session-store';
import { FOOD_DISPOSITIONS } from '../lib/food-dispositions';
import {
  type ApprovalRequest,
  type ApprovalResult,
  useApprovalPromptStore,
} from '../store/approval-prompt-store';

const FOOD_ICON: Record<PreparedDisposition, ReactNode> = {
  NOT_PREPARED: <ChefHatIcon />,
  RESALE: <RecycleIcon />,
  WASTAGE: <Trash2Icon />,
  STAFF_MEAL: <UtensilsIcon />,
};

/**
 * A-366: one screen instead of three (food → PIN → reason). The choices come first; the PIN
 * comes last like a signature, and its last digit finishes it: no Continue, no Confirm.
 */
export function ApprovalDialog() {
  const { t } = useTranslation('pos');
  const prompt = useApprovalPromptStore((s) => s.prompt);
  const settle = useApprovalPromptStore((s) => s.settle);
  return (
    <ResponsiveDialog
      open={!!prompt}
      onOpenChange={(open) => !open && settle(null)}
      title={prompt?.title ?? ''}
      description={
        prompt && (prompt.summary || prompt.change) ? (
          <span className="flex flex-wrap items-center gap-x-2">
            {prompt.summary}
            {prompt.change && (
              <span className="inline-flex items-center gap-1.5 tabular">
                <s>{prompt.change.before}</s>
                <ArrowRightIcon className="size-3.5" aria-label="→" />
                <span className="font-semibold text-foreground">{prompt.change.after}</span>
              </span>
            )}
          </span>
        ) : undefined
      }
      closeLabel={t('common:actions.cancel')}
      size="xl"
    >
      {prompt && <ApprovalPanel key={prompt.seq} request={prompt} onDone={settle} />}
    </ResponsiveDialog>
  );
}

export interface ApprovalPanelProps {
  request: ApprovalRequest;
  onDone: (result: ApprovalResult) => void;
  /** Shown above the choices, e.g. what the discount does (A-368). */
  children?: ReactNode;
  /** The approved change is being saved: keep the PIN pad still. */
  busy?: boolean;
}

/**
 * The approval itself (A-366, A-368): the food (only when the kitchen has it), why, then the PIN,
 * whose last digit checks it and hands back the verification. Used in its own popup or inside
 * another (Discount), so it's always the same.
 */
export function ApprovalPanel({
  request: prompt,
  onDone,
  children,
  busy = false,
}: ApprovalPanelProps) {
  const { t } = useTranslation('pos');
  const { t: ta } = useTranslation('auth');
  const reasons = useReasons(prompt?.action);
  const verify = useVerifyEmployee();
  const errorMessage = useErrorMessage();
  const setLastVerification = useSessionStore((s) => s.setLastVerification);
  const locationId = useSessionStore((s) => s.locationId);
  const { can } = useAccess();

  const [food, setFood] = useState<PreparedDisposition | null>(null);
  /** STAFF_MEAL: who ate it (A-398); empty = the employee who approves. */
  const [eater, setEater] = useState('');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [pin, setPin] = useState('');

  const needsReason = SENSITIVE_ACTIONS[prompt.action].reason;
  const kitchen = prompt.kitchen;
  const reasonOk =
    !needsReason ||
    reasonSelectionSchema.safeParse({ reasonCode: reason, comment: comment || undefined }).success;
  const ready = (!kitchen || !!food) && reasonOk;
  const operatorCan = can(SENSITIVE_ACTIONS[prompt.action].permission);

  const submit = (value: string) => {
    if (!ready || busy) return setPin('');
    verify.mutate(
      { pin: value, action: prompt.action },
      {
        onSuccess: (v) => {
          setLastVerification(v);
          onDone({
            verification: {
              verificationId: v.verificationId,
              reasonCode: needsReason ? reason : '',
              ...(needsReason && comment.trim() ? { reasonComment: comment.trim() } : {}),
            },
            ...(food ? { disposition: food } : {}),
            ...(food === 'STAFF_MEAL' && eater ? { staffMealEmployeeId: eater } : {}),
          });
        },
        onError: () => setPin(''),
      },
    );
  };

  const remaining =
    isApiError(verify.error) && typeof verify.error.details?.attemptsRemaining === 'number'
      ? verify.error.details.attemptsRemaining
      : undefined;
  const notAuthorized =
    isApiError(verify.error) && verify.error.code === 'EMPLOYEE_NOT_AUTHORIZED'
      ? ta('pin.notAuthorized', {
          name: String(verify.error.details?.employee ?? ''),
          action: sensitiveActionLabel(ta, prompt.action).toLowerCase(),
        })
      : null;

  let step = 0;
  const heading = (text: string) => (
    <h3 className="mb-2 text-base font-bold">
      {++step}. {text}
    </h3>
  );

  return (
    <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="min-w-0 space-y-5">
        {children}
        {kitchen && (
          <section>
            {/* Seen before anything is read: this food has gone to the kitchen (A-363). */}
            <p
              role="status"
              className="mb-3 flex items-center gap-3 rounded-xl bg-status-warning/25 px-4 py-3 text-lg font-bold"
            >
              <ChefHatIcon aria-hidden className="size-7 shrink-0" />
              {t(kitchen.scope === 'order' ? 'disposition.orderTitle' : 'disposition.title', {
                name: kitchen.name,
                count: kitchen.quantity,
              })}
            </p>
            {heading(t('approval.food'))}
            <RadioGroup
              value={food ?? ''}
              onValueChange={(v) => setFood(v as PreparedDisposition)}
              aria-label={t('disposition.label')}
              className="grid gap-2 sm:grid-cols-2"
            >
              {FOOD_DISPOSITIONS.map((value) => (
                <RadioCard
                  key={value}
                  value={value}
                  icon={FOOD_ICON[value]}
                  title={t(`disposition.${value}`)}
                  description={t(`disposition.${value}_hint`)}
                  wrapDescription
                />
              ))}
            </RadioGroup>
            {food === 'STAFF_MEAL' && locationId && (
              <div className="mt-3">
                <WhoAteIt
                  locationId={locationId}
                  value={eater}
                  onValueChange={setEater}
                  fallback={t('approval.whoAteDefault')}
                />
              </div>
            )}
          </section>
        )}
        {needsReason && (
          <section>
            {heading(t('approval.why'))}
            <RadioGroup
              value={reason}
              onValueChange={setReason}
              aria-label={t('approval.why')}
              className="grid grid-cols-2 gap-2 lg:grid-cols-3"
            >
              {(reasons.data ?? []).map((r) => (
                <RadioCard
                  key={r.code}
                  value={r.code}
                  title={r.label}
                  className="min-h-12 gap-2 px-3 py-2 text-sm"
                />
              ))}
            </RadioGroup>
            {reasons.isPending && <Loader2Icon className="mt-2 size-5 animate-spin" />}
            {reason === 'OTHER' && (
              <label className="mt-3 block space-y-1.5 text-sm font-medium">
                {t('approval.comment')}
                <TouchInput value={comment} onValueChange={setComment} capitalize autoFocus />
              </label>
            )}
          </section>
        )}
      </div>
      <section className="md:border-l md:pl-6">
        {heading(t('approval.pin'))}
        <p
          className={cn(
            'mb-3 min-h-10 text-sm',
            ready ? 'text-muted-foreground' : 'font-medium text-status-warning-fg',
          )}
        >
          {ready
            ? operatorCan
              ? t('approval.pinHint')
              : ta('pin.managerNeeded')
            : t(kitchen ? 'approval.chooseFoodFirst' : 'approval.chooseFirst')}
        </p>
        <PinKeypad
          value={pin}
          onChange={(v) => {
            if (verify.isError) verify.reset();
            setPin(v);
          }}
          onComplete={submit}
          length={PIN_LENGTH}
          disabled={!ready || verify.isPending || busy}
          error={verify.isError}
          clearLabel={t('common:actions.clear')}
          backspaceLabel={t('common:actions.backspace')}
        />
        <div className="mt-3 min-h-5 text-center text-sm" aria-live="assertive">
          {(verify.isPending || busy) && (
            <span className="inline-flex items-center gap-2 text-muted-foreground">
              <Loader2Icon className="size-4 animate-spin" /> {ta('pin.verifying')}
            </span>
          )}
          {verify.isError && (
            <span className="text-destructive">
              {notAuthorized ?? errorMessage(verify.error)}
              {remaining !== undefined && ` ${ta('pin.attemptsLeft', { count: remaining })}`}
            </span>
          )}
        </div>
      </section>
    </div>
  );
}
