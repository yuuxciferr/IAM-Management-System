import type { Dashboard } from '@iam/contracts';
import { useEffect, useRef, useState } from 'react';

const HEIGHT = 190;
const LEFT = 34;
const BOTTOM = 22;
const TOP = 10;
const HOUR = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });

/** Drawn at its real size, so text and bars keep their proportions on every screen. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Rounds the axis up to 1, 2 or 5 times a power of ten, in whole steps. */
function axis(max: number): number[] {
  const rough = Math.max(1, max) / 4;
  const power = 10 ** Math.floor(Math.log10(Math.max(rough, 1)));
  const step = Math.max(1, ([1, 2, 5, 10].find((m) => m * power >= rough) ?? 10) * power);
  const count = Math.max(1, Math.ceil(max / step));
  return Array.from({ length: count + 1 }, (_, i) => i * step);
}

/** A column with a rounded top and a square base. */
function column(x: number, y: number, width: number, height: number, rounded: boolean): string {
  const r = rounded ? Math.min(4, height, width / 2) : 0;
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

export function SignInChart({ data }: { data: Dashboard['signIns'] }) {
  const [ref, total] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const ticks = axis(Math.max(...data.map((d) => d.success + d.failed), 0));
  const top = ticks.at(-1) ?? 1;
  const plot = HEIGHT - TOP - BOTTOM;
  const y = (value: number) => TOP + plot * (1 - value / top);
  const band = (total - LEFT) / data.length;
  const width = Math.max(1, Math.min(24, band * 0.62));
  // Leave about 56 pixels for each hour label.
  const every = Math.max(1, Math.ceil(56 / Math.max(band, 1)));
  const current = active === null ? undefined : data[active];

  return (
    <div className="px-4 pt-3 pb-4">
      <div className="mb-2 flex min-h-6 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
        <ul className="flex gap-4 text-soft">
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-chart-ok" /> Successful
          </li>
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-chart-bad" /> Failed
          </li>
        </ul>
        <p className="tabular-nums" aria-live="polite">
          {current && (
            <>
              <span className="text-soft">{HOUR.format(new Date(current.hour))}</span> {current.success}{' '}
              successful, {current.failed} failed
            </>
          )}
        </p>
      </div>
      <div ref={ref} className="h-[190px] overflow-hidden">
        <svg
          width={total}
          height={HEIGHT}
          className="block"
          role="img"
          aria-label="Sign-ins per hour, last 24 hours"
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line x1={LEFT} x2={total} y1={y(tick)} y2={y(tick)} className="stroke-line" strokeWidth={1} />
              <text
                x={LEFT - 8}
                y={y(tick) + 4}
                textAnchor="end"
                className="fill-soft text-[11px] tabular-nums"
              >
                {tick}
              </text>
            </g>
          ))}
          {data.map((d, i) => {
            const x = LEFT + band * i + (band - width) / 2;
            const base = y(0);
            const ok = base - y(d.success);
            const bad = base - y(d.failed);
            const gap = ok && bad ? 2 : 0;
            return (
              <g key={d.hour} onPointerEnter={() => setActive(i)} onPointerLeave={() => setActive(null)}>
                <rect
                  x={LEFT + band * i}
                  y={TOP}
                  width={band}
                  height={plot}
                  className={active === i ? 'fill-ink/5' : 'fill-transparent'}
                />
                {ok > 0 && <path d={column(x, base - ok, width, ok, !bad)} className="fill-chart-ok" />}
                {bad > 0 && (
                  <path
                    d={column(x, base - ok - bad, width, Math.max(1, bad - gap), true)}
                    className="fill-chart-bad"
                  />
                )}
                {i % every === Math.floor(every / 2) && i < data.length - 1 && (
                  <text
                    x={x + width / 2}
                    y={HEIGHT - 5}
                    textAnchor="middle"
                    className="fill-soft text-[11px] tabular-nums"
                  >
                    {HOUR.format(new Date(d.hour))}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
      <details className="mt-1 text-sm">
        <summary className="w-fit text-soft hover:text-ink">Show as table</summary>
        <table className="mt-2 w-full max-w-sm tabular-nums">
          <thead>
            <tr className="text-left text-soft">
              <th className="font-medium">Hour</th>
              <th className="font-medium">Successful</th>
              <th className="font-medium">Failed</th>
            </tr>
          </thead>
          <tbody>
            {data
              .filter((d) => d.success || d.failed)
              .map((d) => (
                <tr key={d.hour}>
                  <td>{HOUR.format(new Date(d.hour))}</td>
                  <td>{d.success}</td>
                  <td>{d.failed}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
