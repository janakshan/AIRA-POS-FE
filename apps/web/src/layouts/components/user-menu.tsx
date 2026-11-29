import {
  Avatar,
  AvatarFallback,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@rbp/ui';
import {
  BookOpenIcon,
  KeyboardIcon,
  LanguagesIcon,
  LayoutTemplateIcon,
  LogOutIcon,
  Maximize2Icon,
  Minimize2Icon,
  MonitorIcon,
  PaletteIcon,
  RotateCwIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { useMe } from '@/features/auth/api/queries';
import { useSignOut } from './use-sign-out';
import { useDisplayOptions } from '@/features/customer-display/hooks/use-display-options';
import { useOpenCustomerDisplay } from '@/features/customer-display/hooks/use-open-customer-display';
import { initials } from '@/lib/format';
import { useIsMobile } from '@/lib/use-media-query';
import { useFullscreen } from '@/lib/use-auto-fullscreen';
import { LanguageRadioItems } from './language-menu';
import { ThemeRadioItems } from './theme-menu';
import { TouchKeyboardRadioItems } from './touch-keyboard-menu';
import { useCanChooseUiMode } from '@/features/ui-mode/use-can-choose-ui-mode';
import { UiModeItems } from './ui-mode-menu';

export function UserMenu() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: me } = useMe();
  // Signs out at once, unless sales here aren't paid yet: then they're listed first (A-377).
  const signOut = useSignOut();
  // Phones have no room beside the menu for a sub-menu (it opened off-screen): list inline.
  const inline = useIsMobile();
  const uiModeChoice = useCanChooseUiMode();
  const fullscreen = useFullscreen();
  const openDisplay = useOpenCustomerDisplay();
  const displayOn = useDisplayOptions().enabled;
  const onPos = useLocation().pathname.startsWith('/pos') && displayOn;
  if (!me) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="rounded-full"
          aria-label={t('shell.account')}
        >
          <Avatar className="size-9">
            <AvatarFallback>{initials(me.user.displayName)}</AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <span className="block text-sm font-medium text-foreground">{me.user.displayName}</span>
          <span className="block truncate text-xs">{me.user.email}</span>
          <span className="mt-1 block text-xs">{me.roles.map((r) => r.name).join(', ')}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {inline ? (
          <>
            <DropdownMenuLabel className="flex items-center gap-2 text-xs">
              <LanguagesIcon className="size-4" /> {t('shell.language')}
            </DropdownMenuLabel>
            <LanguageRadioItems />
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="flex items-center gap-2 text-xs">
              <PaletteIcon className="size-4" /> {t('shell.theme')}
            </DropdownMenuLabel>
            <ThemeRadioItems />
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="flex items-center gap-2 text-xs">
              <KeyboardIcon className="size-4" /> {t('shell.touchKeyboard')}
            </DropdownMenuLabel>
            <TouchKeyboardRadioItems />
            {uiModeChoice && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="flex items-center gap-2 text-xs">
                  <LayoutTemplateIcon className="size-4" /> {t('uiMode.title')}
                </DropdownMenuLabel>
                <UiModeItems />
              </>
            )}
          </>
        ) : (
          <>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <LanguagesIcon /> {t('shell.language')}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent collisionPadding={8}>
                <LanguageRadioItems />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <PaletteIcon /> {t('shell.theme')}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent collisionPadding={8}>
                <ThemeRadioItems />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <KeyboardIcon /> {t('shell.touchKeyboard')}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent collisionPadding={8}>
                <TouchKeyboardRadioItems />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            {uiModeChoice && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <LayoutTemplateIcon /> {t('uiMode.title')}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent collisionPadding={8}>
                  <UiModeItems />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
          </>
        )}
        <DropdownMenuSeparator />
        {fullscreen.supported && (
          <DropdownMenuItem onSelect={fullscreen.toggle}>
            {fullscreen.active ? <Minimize2Icon /> : <Maximize2Icon />}
            {fullscreen.active ? t('shell.exitFullscreen') : t('shell.fullscreen')}
          </DropdownMenuItem>
        )}
        {onPos && (
          <DropdownMenuItem onSelect={() => void openDisplay()}>
            <MonitorIcon /> {t('shell.customerDisplay')}
          </DropdownMenuItem>
        )}
        {/* Full reload: un-sticks the UI and picks up a new app version. The cart is persisted. */}
        <DropdownMenuItem onSelect={() => window.location.reload()}>
          <RotateCwIcon /> {t('shell.reloadApp')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate('/guide')}>
          <BookOpenIcon /> {t('shell.userGuide')}
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={signOut.request}>
          <LogOutIcon /> {t('actions.signOut')}
        </DropdownMenuItem>
      </DropdownMenuContent>
      {signOut.dialog}
    </DropdownMenu>
  );
}
