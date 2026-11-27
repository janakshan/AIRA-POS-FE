import type { TenantAnnouncement } from '@rbp/types';
import { Button } from '@rbp/ui';
import { cn } from '@rbp/utils';
import { useQuery } from '@tanstack/react-query';
import { MegaphoneIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, demoClient } from '@/lib/api';
import { env } from '@/lib/env';
import { supports } from '@/lib/integration';
import { safeLocalStorage } from '@/lib/storage';
import { useSessionStore } from '@/stores/session-store';

const DISMISSED_KEY = 'rbp.announcements.dismissed';

function readDismissed(): string[] {
  try {
    const raw = safeLocalStorage.getItem(DISMISSED_KEY);
    return typeof raw === 'string' ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

/**
 * ADM-007: messages from the platform (maintenance, billing, new features) above every page.
 * Until the backend has them, real mode reads them from the demo data like the admin console.
 */
export function AnnouncementBanner() {
  const { t } = useTranslation();
  const signedIn = useSessionStore((s) => !!s.accessToken);
  const [dismissed, setDismissed] = useState(readDismissed);
  const client = !env.isMock && env.adminApi === 'mock' ? demoClient : apiClient;
  const { data } = useQuery({
    queryKey: ['me', 'announcements'],
    queryFn: () => client.get<TenantAnnouncement[]>('/api/v1/me/announcements'),
    enabled: signedIn && supports('adminAnnouncements'),
    refetchInterval: 60_000,
    retry: false,
  });
  const visible = (data ?? []).filter((a) => !dismissed.includes(a.id));
  if (visible.length === 0) return null;

  const dismiss = (id: string) => {
    const next = [...dismissed, id].slice(-50);
    setDismissed(next);
    void safeLocalStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
  };

  return (
    <div className="space-y-px print:hidden" role="region" aria-label={t('announcement.from')}>
      {visible.map((a) => (
        <div
          key={a.id}
          role={a.level === 'WARNING' ? 'alert' : 'status'}
          className={cn(
            'flex items-start gap-3 px-4 py-2 text-sm',
            a.level === 'WARNING'
              ? 'bg-status-warning/15 text-status-warning-fg'
              : 'bg-status-info/12 text-status-info-fg',
          )}
        >
          <MegaphoneIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p className="min-w-0 flex-1">
            <span className="font-semibold">{a.title}</span>
            <span className="mx-1.5 opacity-60">·</span>
            {a.body}
          </p>
          <Button
            variant="ghost"
            size="icon"
            className="-my-1 size-7 shrink-0"
            aria-label={t('announcement.dismiss')}
            onClick={() => dismiss(a.id)}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
      ))}
    </div>
  );
}
