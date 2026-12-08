import { isApiError } from '@rbp/api-client';
import { Alert, Button, ResponsiveDialog, Skeleton, toast } from '@rbp/ui';
import { FileBarChartIcon, PrinterIcon } from 'lucide-react';
import { type ComponentProps, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NeedsApi } from '@/components/needs-api';
import { QueryError } from '@/components/query-error';
import { WhenOpen } from '@/components/when-open';
import { useMe } from '@/features/auth/api/queries';
import { useAccess } from '@/features/auth/hooks/use-access';
import { useXReport } from '../api/queries';
import { XReportSlip } from './till-slip';
import { useSlipPrinter } from './use-slip-printer';

/**
 * POS-013 X report (A-421): a shift's sales and cash so far, on screen and on the receipt
 * printer. Without `shiftId` it is this device's open shift.
 */
export function XReportDialog({
  open,
  onOpenChange,
  shiftId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shiftId?: string;
}) {
  const { t } = useTranslation('pos');
  const { data: me } = useMe();
  const deviceId = me?.device?.id;
  const report = useXReport(shiftId ? { shiftId } : deviceId ? { deviceId } : {}, open);
  const printer = useSlipPrinter();
  const data = report.data;
  const noShift =
    report.isError && isApiError(report.error) && report.error.details?.reason === 'NO_OPEN_SHIFT';

  return (
    <>
      <ResponsiveDialog
        open={open}
        onOpenChange={onOpenChange}
        title={
          data ? t('tillReport.x.titleOf', { number: data.shift.number }) : t('tillReport.x.title')
        }
        closeLabel={t('tillReport.close')}
        footer={
          <>
            <Button
              variant="outline"
              size="pos"
              disabled={!data}
              onClick={() => {
                if (!data) return;
                printer.print(<XReportSlip report={data} print />);
                toast.success(t('tillReport.printed'));
              }}
            >
              <PrinterIcon /> {t('tillReport.print')}
            </Button>
            <Button size="pos" variant="secondary" onClick={() => onOpenChange(false)}>
              {t('tillReport.close')}
            </Button>
          </>
        }
      >
        <div data-screen-id="POS-013" className="space-y-4">
          {noShift ? (
            <Alert tone="info" title={t('tillReport.x.noShift')} />
          ) : report.isError ? (
            <QueryError error={report.error} onRetry={() => report.refetch()} />
          ) : !data ? (
            <Skeleton className="mx-auto h-96 max-w-[22rem]" />
          ) : (
            <div
              // Scrollable: keyboard users can focus it and scroll with the arrow keys.
              tabIndex={0}
              role="region"
              aria-label={t('tillReport.x.titleOf', { number: data.shift.number })}
              className="max-h-[55dvh] overflow-y-auto rounded-lg bg-muted/40 p-3 focus-ring"
            >
              <XReportSlip report={data} />
            </div>
          )}
        </div>
      </ResponsiveDialog>
      {printer.printCopy}
    </>
  );
}

/**
 * The X report button for the till and the shifts page: shown to people who run a cash drawer,
 * marked Needs API until the server has the report.
 */
export function XReportButton({
  shiftId,
  label,
  ...props
}: Omit<ComponentProps<typeof Button>, 'onClick' | 'children'> & {
  shiftId?: string;
  /** Accessible name when the visible text is short or hidden. */
  label?: string;
}) {
  const { t } = useTranslation('pos');
  const { can } = useAccess();
  const [open, setOpen] = useState(false);
  if (!can('pos.drawer.open') && !can('pos.dayEnd.close')) return null;
  return (
    <>
      <NeedsApi capability="xReport">
        <Button
          {...props}
          aria-label={label ?? t('tillReport.x.button')}
          onClick={() => setOpen(true)}
        >
          <FileBarChartIcon />
          <span className={props.size === 'icon' ? 'sr-only' : 'hidden xl:inline'}>
            {t('tillReport.x.button')}
          </span>
        </Button>
      </NeedsApi>
      <WhenOpen open={open}>
        <XReportDialog open={open} onOpenChange={setOpen} {...(shiftId ? { shiftId } : {})} />
      </WhenOpen>
    </>
  );
}
