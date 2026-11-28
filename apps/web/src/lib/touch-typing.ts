import { type TouchTypingOptions, useTouchTyping } from '@rbp/ui';
import { useTranslation } from 'react-i18next';
import { useMediaQuery } from '@/lib/use-media-query';
import { useTouchKeyboard } from '@/lib/use-touch-keyboard';

/**
 * This till's on-screen keyboard (A-355, A-356): whether it shows (the setting, a touch screen,
 * tablet width and up — phones keep their own) and its labels. Pass to `ReasonDialog`.
 */
export function useTouchKeyboardSetup(): Pick<
  TouchTypingOptions,
  'enabled' | 'labels' | 'ariaLabel'
> {
  const { t } = useTranslation();
  const wide = useMediaQuery('(min-width: 768px)');
  const enabled = useTouchKeyboard() && wide;
  return {
    enabled,
    ariaLabel: t('keyboard.label'),
    labels: {
      space: t('keyboard.space'),
      backspace: t('keyboard.backspace'),
      done: t('keyboard.done'),
      shift: t('keyboard.shift'),
    },
  };
}

/** `useTouchTyping` with this till's setting and labels. */
export function useAppTouchTyping(
  options: Omit<TouchTypingOptions, 'enabled' | 'labels' | 'ariaLabel'>,
) {
  return useTouchTyping({ ...useTouchKeyboardSetup(), ...options });
}
