import { cn } from '@rbp/utils';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { useMe } from '@/features/auth/api/queries';

/** Live time and date in the shop's timezone, for till headers (full screen hides the OS clock). */
export function HeaderClock({ className }: { className?: string }) {
  const { i18n } = useTranslation();
  const { data: me } = useMe();
  const locale = localeFor(i18n.language);
  const timeZone = me?.tenant.timezone ?? 'Asia/Colombo';
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    // Tick on the minute boundary so the display never lags the wall clock.
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(
        () => {
          setNow(new Date());
          schedule();
        },
        60_000 - (Date.now() % 60_000),
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, []);

  const timeFormat = new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone });
  const time = timeFormat.format(now);
  // Parts in the locale's own order (Tamil/Sinhala put the period first), so digits can animate.
  const parts = timeFormat.formatToParts(now);
  const date = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone,
  }).format(now);

  return (
    <time
      dateTime={now.toISOString()}
      className={cn('flex shrink-0 flex-col items-end leading-tight tabular-nums', className)}
    >
      <span className="text-lg font-bold">
        <span className="sr-only">{time}</span>
        <span aria-hidden className="inline-flex items-baseline">
          {parts.map((part, i) =>
            part.type === 'hour' || part.type === 'minute' ? (
              // Each digit is keyed by its value: when the minute turns, only the digits that
              // changed roll up into place.
              <span key={`${i}-${part.type}`} className="inline-flex overflow-hidden">
                {[...part.value].map((digit, d) => (
                  <span
                    key={`${d}-${digit}`}
                    className="inline-block motion-safe:animate-in motion-safe:duration-300 motion-safe:ease-out motion-safe:fade-in motion-safe:slide-in-from-bottom-3"
                  >
                    {digit}
                  </span>
                ))}
              </span>
            ) : part.type === 'literal' && part.value.trim() === ':' ? (
              // The colon blinks with the seconds, like a till's clock.
              <span key={i} className="motion-safe:animate-[clock-blink_1s_steps(1,end)_infinite]">
                {part.value}
              </span>
            ) : (
              <span key={i} className="whitespace-pre">
                {part.value}
              </span>
            ),
          )}
        </span>
      </span>
      <span className="text-xs opacity-75">{date}</span>
    </time>
  );
}
