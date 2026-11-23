import { useOnlyConnected } from '@/lib/integration';
import { isScreenLive } from '@/navigation/nav-config';

/**
 * For in-page links to another screen: `live` = the server serves it; `show` = render the link
 * (always, unless it isn't connected and only connected modules are wanted).
 */
export function useScreenLink(key: string): { live: boolean; show: boolean } {
  const onlyConnected = useOnlyConnected();
  const live = isScreenLive(key);
  return { live, show: live || !onlyConnected };
}
