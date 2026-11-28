import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@rbp/ui';
import { useTranslation } from 'react-i18next';
import { type TouchKeyboardMode, useUiStore } from '@/stores/ui-store';

/** This till's on-screen keyboard: Auto (touch screens), Always or Off (A-355). */
export function TouchKeyboardRadioItems() {
  const { t } = useTranslation();
  const mode = useUiStore((s) => s.touchKeyboard);
  const setMode = useUiStore((s) => s.setTouchKeyboard);
  return (
    <DropdownMenuRadioGroup value={mode} onValueChange={(v) => setMode(v as TouchKeyboardMode)}>
      <DropdownMenuRadioItem value="auto">{t('shell.touchKeyboardAuto')}</DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="always">{t('shell.touchKeyboardAlways')}</DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="off">{t('shell.touchKeyboardOff')}</DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  );
}
