import { FullPageLoader } from '@rbp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { useSessionStore } from '@/stores/session-store';
import { useSupportSession } from '@/stores/support-session-store';

interface Payload {
  accessToken: string;
  expiresAt: string;
  user: { name: string };
  tenant: { name: string };
}

/** Opened by the admin console: `/support-session#s=<base64 JSON>` (hash: never sent or logged). */
export function SupportSessionStart() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const done = useRef(false);

  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const raw = new URLSearchParams(window.location.hash.slice(1)).get('s');
    history.replaceState(null, '', window.location.pathname);
    try {
      const p = JSON.parse(decodeURIComponent(escape(atob(raw ?? '')))) as Payload;
      if (!p.accessToken) throw new Error('No token');
      qc.clear();
      const session = useSessionStore.getState();
      session.signOut();
      session.signIn(p.accessToken);
      session.setDevice(null);
      useSupportSession.getState().start({
        userName: p.user.name,
        tenantName: p.tenant.name,
        endsAt: p.expiresAt,
      });
      void navigate('/select-location', { replace: true });
    } catch {
      void navigate('/login', { replace: true });
    }
  }, [navigate, qc]);

  return <FullPageLoader />;
}
