import type { UiMode } from '@rbp/types';
import { DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, toast } from '@rbp/ui';
import { LayoutGridIcon, MonitorSmartphoneIcon, Undo2Icon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/components/use-error-message';
import { useMe, useSaveMyPreferences } from '@/features/auth/api/queries';
import { useAccess } from '@/features/auth/hooks/use-access';
import { useUiMode } from '@/features/ui-mode/use-ui-mode';
import { useUiModeOverride } from '@/features/ui-mode/ui-mode-store';

/**
 * Screen style in the account menu: a personal choice (while the business allows it) and, for
 * admins, a "just this session" switch so support can use the other style on a Classic till.
 */
export function UiModeItems() {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const { data: me } = useMe();
  const { can } = useAccess();
  const { mode } = useUiMode();
  const save = useSaveMyPreferences();
  const override = useUiModeOverride((s) => s.override);
  const setOverride = useUiModeOverride((s) => s.setOverride);
  if (!me) return null;
  const other: UiMode = mode === 'classic' ? 'modern' : 'classic';

  return (
    <>
      {me.tenant.branding.allowStaffUiChoice && (
        <DropdownMenuRadioGroup
          value={me.tenantUser.uiMode ?? 'inherit'}
          onValueChange={(v) =>
            save.mutate(
              { uiMode: v === 'inherit' ? null : (v as UiMode) },
              { onError: (e) => toast.error(errorMessage(e)) },
            )
          }
        >
          <DropdownMenuRadioItem value="inherit">
            <MonitorSmartphoneIcon /> {t('uiMode.followTill')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="modern">
            <LayoutGridIcon /> {t('uiMode.modern')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="classic">
            <LayoutGridIcon /> {t('uiMode.classic')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      )}
      {can('settings.manage') && (
        <DropdownMenuItem onSelect={() => setOverride(override ? null : other)}>
          <Undo2Icon />
          {override
            ? t('uiMode.endSession')
            : t('uiMode.sessionSwitch', { mode: t(`uiMode.${other}`) })}
        </DropdownMenuItem>
      )}
    </>
  );
}
