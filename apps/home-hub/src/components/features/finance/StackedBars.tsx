'use client';
import { stackedBars } from './chart-geometry';
import styles from './finance.module.css';
import { ChartFrame, useWidth } from './LineChart';

const HEIGHT = 230;
const AXIS = HEIGHT - 30;
const RADIUS = 4;

/** A bar part standing on `y + height`, with its two upper corners rounded when it is the top of the bar. */
function part(x: number, width: number, y: number, height: number, isTop: boolean): string {
  const r = isTop ? Math.min(RADIUS, height, width / 2) : 0;
  return `M${x} ${y + height}V${y + r}q0 ${-r} ${r} ${-r}H${x + width - r}q${r} 0 ${r} ${r}V${y + height}z`;
}

/** One bar per row of two parts: your own below, the other on top, the sum written over them. */
export function StackedBars({ rows, names, format }: {
  rows: { label: string; own: number; other: number; total: number }[];
  names: { own: string; other: string };
  format: (value: number) => string;
}) {
  const [frame, width] = useWidth();
  const box = { width, height: HEIGHT, top: 26, right: 0, bottom: HEIGHT - AXIS, left: 0 };
  const bars = stackedBars(rows.map(({ own, other }) => [own, other]), box, { gap: 2, maxWidth: 64 });
  const middles = bars.map((bar) => bar.x + bar.width / 2);
  const tops = bars.map((bar) => Math.min(bar.upper.y, bar.lower.y));
  const values = ({ own, other }: (typeof rows)[number]) => [
    { name: names.own, value: format(own), tone: 'own' as const },
    { name: names.other, value: format(other), tone: 'other' as const },
  ];
  const alt = rows
    .map((row) => `${row.label}: ${values(row).map(({ name, value }) => `${name} ${value}`).join(', ')}`)
    .join('; ');

  return (
    <ChartFrame
      frame={frame} width={width} height={HEIGHT} alt={alt}
      // Over the sum, not only over the bar.
      stops={middles.map((x, i) => ({ x, y: tops[i] - 16 }))}
      title={(place) => rows[place].label} rows={(place) => values(rows[place])}
    >
      {(selected) => (
        <>
          <line className={styles.axis} x1={0} x2={width} y1={AXIS} y2={AXIS} />
          {bars.map(({ x, width: size, lower, upper }, i) => (
            <g key={rows[i].label} className={selected !== null && selected !== i ? styles.faded : undefined}>
              {lower.height > 0 && (
                <path data-tone="own" className={styles.fill} d={part(x, size, lower.y, lower.height, upper.height === 0)} />
              )}
              {upper.height > 0 && (
                <path data-tone="other" className={styles.fill} d={part(x, size, upper.y, upper.height, true)} />
              )}
              <text className={styles.strong} x={middles[i]} y={tops[i] - 9} textAnchor="middle">{format(rows[i].total)}</text>
              <text x={middles[i]} y={HEIGHT - 8} textAnchor="middle">{rows[i].label}</text>
            </g>
          ))}
        </>
      )}
    </ChartFrame>
  );
}
