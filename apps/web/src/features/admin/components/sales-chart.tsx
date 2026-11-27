import { useId, useState } from 'react';
import { money } from '../lib/format';

interface Day {
  date: string;
  count: number;
  value: number;
}

const W = 720;
const H = 200;
const PAD = { top: 12, right: 8, bottom: 24, left: 56 };

/** Compact amount for the axis: 12.5k, 1.2M (minor units → major). */
function short(minor: number) {
  const v = minor / 100;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(v >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(v));
}

/** ADM usage: paid sales per day. One series, one hue; hover a bar for the day's numbers. */
export function SalesChart({ days, currency }: { days: Day[]; currency: string }) {
  const titleId = useId();
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d.value));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const step = plotW / Math.max(1, days.length);
  const barW = Math.max(2, step - 2);
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
  const ticks = [0, max / 2, max];
  const hovered = hover !== null ? days[hover] : undefined;
  const label = (d: string) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });

  return (
    <figure className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-labelledby={titleId}
        onMouseLeave={() => setHover(null)}
      >
        <title id={titleId}>Paid sales per day, last {days.length} days</title>
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(t)}
              y2={y(t)}
              className="stroke-border"
              strokeWidth={1}
            />
            <text
              x={PAD.left - 8}
              y={y(t)}
              textAnchor="end"
              dominantBaseline="middle"
              className="fill-muted-foreground text-[11px] tabular-nums"
            >
              {short(t)}
            </text>
          </g>
        ))}
        {days.map((d, i) => {
          const x = PAD.left + i * step + 1;
          const h = Math.max(d.value > 0 ? 2 : 0, PAD.top + plotH - y(d.value));
          const top = PAD.top + plotH - h;
          const r = Math.min(4, barW / 2, h);
          return (
            <g key={d.date}>
              {h > 0 && (
                <path
                  d={`M${x},${PAD.top + plotH} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${PAD.top + plotH} Z`}
                  className={hover === i ? 'fill-primary' : 'fill-primary/75'}
                />
              )}
              {/* Hit target: the whole column, taller and wider than the bar. */}
              <rect
                x={PAD.left + i * step}
                y={PAD.top}
                width={step}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
              />
            </g>
          );
        })}
        {[0, Math.floor((days.length - 1) / 2), days.length - 1].map((i) =>
          days[i] ? (
            <text
              key={i}
              x={PAD.left + i * step + step / 2}
              y={H - 6}
              textAnchor={i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'}
              className="fill-muted-foreground text-[11px]"
            >
              {label(days[i].date)}
            </text>
          ) : null,
        )}
      </svg>
      {hovered && hover !== null && (
        <div
          className="pointer-events-none absolute top-0 rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md"
          style={{
            left: `${((PAD.left + hover * step + step / 2) / W) * 100}%`,
            transform: `translateX(${hover > days.length / 2 ? '-100%' : '0'})`,
          }}
        >
          <p className="font-medium">{label(hovered.date)}</p>
          <p className="tabular-nums">{money(hovered.value, currency)}</p>
          <p className="text-muted-foreground">
            {hovered.count} sale{hovered.count === 1 ? '' : 's'}
          </p>
        </div>
      )}
      <table className="sr-only">
        <caption>Paid sales per day</caption>
        <thead>
          <tr>
            <th>Date</th>
            <th>Sales</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.date}>
              <td>{d.date}</td>
              <td>{d.count}</td>
              <td>{money(d.value, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
