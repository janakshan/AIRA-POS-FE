/** Timestamps are stored/transported as ISO-8601 UTC and only localised for display. */

export function nowIso(): string {
  return new Date().toISOString();
}

export function addMinutes(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

export function formatDateTime(
  iso: string,
  opts: { locale?: string; timeZone?: string } = {},
): string {
  return new Intl.DateTimeFormat(opts.locale ?? 'en-LK', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: opts.timeZone ?? 'Asia/Colombo',
  }).format(new Date(iso));
}

/** Date only, e.g. "27 Sept 2026". */
export function formatDate(iso: string, opts: { locale?: string; timeZone?: string } = {}): string {
  return new Intl.DateTimeFormat(opts.locale ?? 'en-LK', {
    dateStyle: 'medium',
    timeZone: opts.timeZone ?? 'Asia/Colombo',
  }).format(new Date(iso));
}

/** "5m", "1h 12m" — used for KOT age and similar. */
export function formatElapsed(fromIso: string, toIso: string = nowIso()): string {
  const totalMinutes = Math.max(
    0,
    Math.floor((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 60_000),
  );
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

/**
 * A clock hour in 12-hour form: 14 → "2 PM", 14.5 → "2:30 PM" (half-hour zones). The hour is
 * already local, so it is formatted as-is (UTC formatter, no further shift).
 */
export function formatHour(hour: number, locale = 'en-LK'): string {
  const minutes = Math.round((((hour % 24) + 24) % 24) * 60);
  return new Intl.DateTimeFormat(locale, {
    hour: 'numeric',
    ...(minutes % 60 ? { minute: '2-digit' } : {}),
    hourCycle: 'h12',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(2000, 0, 1, 0, minutes)));
}

/** "2 PM – 3 PM": the hour bucket starting at `hour`. */
export function formatHourRange(hour: number, locale = 'en-LK'): string {
  return `${formatHour(hour, locale)} – ${formatHour(hour + 1, locale)}`;
}
