import { Button } from '@rbp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { LifeBuoyIcon } from 'lucide-react';
import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useSessionStore } from '@/stores/session-store';
import { useSupportSession } from '@/stores/support-session-store';

/**
 * ADM support sign-in: always on screen while a platform admin acts as a tenant user, with the
 * time it ends and a way out. The session ends by itself at that time (the token can't refresh).
 */
export function SupportSessionBanner() {
  const { t, i18n } = useTranslation();
  const session = useSupportSession((s) => s.session);
  const signedIn = useSessionStore((s) => !!s.accessToken);
  const navigate = useNavigate();
  const qc = useQueryClient();

  const end = useCallback(() => {
    useSupportSession.getState().clear();
    useSessionStore.getState().signOut();
    qc.clear();
    window.close();
    void navigate('/login', { replace: true });
  }, [navigate, qc]);

  useEffect(() => {
    if (!session) return;
    if (!signedIn) {
      useSupportSession.getState().clear();
      return;
    }
    const left = Date.parse(session.endsAt) - Date.now();
    if (left <= 0) {
      end();
      return;
    }
    const timer = window.setTimeout(end, left);
    return () => window.clearTimeout(timer);
  }, [session, signedIn, end]);

  if (!session || !signedIn) return null;
  const time = new Date(session.endsAt).toLocaleTimeString(i18n.language, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <div
      role="status"
      className="fixed bottom-3 left-1/2 z-[60] flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-3 rounded-full bg-amber-400 py-1.5 pr-1.5 pl-4 text-sm text-black shadow-lg print:hidden"
    >
      <LifeBuoyIcon className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">
        {t('supportSession.banner', {
          name: session.userName,
          business: session.tenantName,
          time,
        })}
      </span>
      <Button size="sm" variant="secondary" className="h-7 shrink-0 rounded-full" onClick={end}>
        {t('supportSession.end')}
      </Button>
    </div>
  );
}
