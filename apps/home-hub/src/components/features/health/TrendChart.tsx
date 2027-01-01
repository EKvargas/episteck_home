import { useId } from 'react';
import { chartLayout, SMALL_SIZE, VALUE_SIZE, type ChartText } from './chart-layout';
import { dated } from './health-format';
import { limitLines, type LabPoint, type LabSeries, type Limit } from './labs-model';
import { trendNotes, trendPoints } from './trend-model';
import styles from './TrendChart.module.css';

/** The size of a point: 4 units around its middle, and a ring of the card around that. */
const DOT = 4;

/**
 * How one test changed: a line through its values, oldest first. Every value is written beside its point,
 * so there is nothing to hover; one without room is only in the list under it, and the chart says so. Drawn
 * on the server, without a script. `marks` are dated texts, something that happened that day: a numbered
 * line each, with the texts under the chart. Where there is no such list (`hasList`), it speaks of none.
 */
export function TrendChart({ title, series, limit, marks = [], today, lower = 0, hasList = true }: {
  /** The test, as the text alternative names it; the screen writes it over the chart. */
  title: string;
  series: Pick<LabSeries, 'unit'> & { points: LabPoint[] };
  limit: Limit | null;
  marks?: { on: string; text: string }[];
  today: string | undefined;
  /** See chart-layout.ts. */
  lower?: number;
  hasList?: boolean;
}) {
  const describedBy = useId();
  const points = trendPoints(series.points);
  if (points.length === 0) return <p className={styles.note}>Sin gráfico: ningún resultado se puede dibujar.</p>;

  const limits = limitLines(limit);
  const chart = chartLayout({ points, limits, marks, today, lower });
  const notes = trendNotes(series.points, chart.leftOut, hasList);
  const words = [
    ...points.map((point) => `${dated(point.on, today)}: ${point.text}${point.word ? `, ${point.word.text}` : ''}`),
    ...limits.map((one) => one.text), ...notes,
  ].join('. ');

  return (
    <figure className={styles.chart} data-urgent={points.some((point) => point.urgent) || undefined} data-testid="trend-chart">
      <div className={styles.scroll}>
        <svg
          viewBox={`0 ${chart.start} ${chart.width} ${chart.height}`} style={{ minWidth: `${chart.width / 16}rem` }}
          role="img" aria-label={`Gráfico de ${title}, ${series.unit ?? 'sin unidad'}`} aria-describedby={describedBy}
        >
          <line className={styles.axis} x1={0} x2={chart.width} y1={chart.bottom} y2={chart.bottom} />
          {chart.ticks.map((x) => <line key={x} className={styles.axis} x1={x} x2={x} y1={chart.bottom} y2={chart.bottom + 4} />)}
          {chart.marks.map((mark) => (
            <path
              key={mark.label.text} className={styles.markLine}
              d={`M${(mark.label.left + mark.label.right) / 2} ${mark.label.bottom}L${mark.x} ${chart.top}V${chart.bottom}`}
            />
          ))}
          {chart.limits.map(({ y, label, inLegend }) => (
            <g key={label.text} className={styles.limit}>
              <line x1={0} x2={chart.width} y1={y} y2={y} />
              {inLegend && <line x1={0} x2={label.left - 4} y1={(label.top + label.bottom) / 2} y2={(label.top + label.bottom) / 2} />}
            </g>
          ))}
          {chart.line && <polyline className={styles.line} points={chart.line.map(({ x, y }) => `${x},${y}`).join(' ')} />}
          {chart.values.map(({ leader }, index) => leader && (
            <line key={index} className={styles.leader} x1={leader[0].x} y1={leader[0].y} x2={leader[1].x} y2={leader[1].y} />
          ))}
          {chart.dots.map(({ x, y, urgent }, index) => (urgent
            ? <path key={index} className={styles.dot} data-urgent d={`M${x} ${y - DOT - 1.5}l${DOT + 1.5} ${2 * DOT + 1}h${-2 * DOT - 3}z`} />
            : <circle key={index} className={styles.dot} cx={x} cy={y} r={DOT} />))}
          {chart.limits.map(({ label }) => <Label key={label.text} label={label} size={SMALL_SIZE} kind="limit" />)}
          {chart.dates.map((label, index) => <Label key={index} label={label} size={SMALL_SIZE} kind="date" />)}
          {chart.marks.map(({ label }) => <Label key={label.text} label={label} size={SMALL_SIZE} kind="mark" />)}
          {chart.values.map((label, index) => <Label key={index} label={label} size={VALUE_SIZE} kind="value" />)}
        </svg>
      </div>
      <p id={describedBy} className="visually-hidden">{words}</p>
      {chart.marks.length > 0 && (
        <ol className={styles.marks}>
          {chart.marks.map((mark) => <li key={mark.label.text}>{dated(mark.on, today)}: {mark.text}</li>)}
        </ol>
      )}
      {notes.map((note) => <p key={note} className={styles.note} aria-hidden="true">{note}</p>)}
    </figure>
  );
}

function Label({ label: { text, left, right, bottom, top }, size, kind }: {
  label: ChartText; size: number; kind: 'value' | 'date' | 'limit' | 'mark';
}) {
  return (
    <text
      className={styles.text} data-kind={kind} fontSize={size} textAnchor="middle"
      x={(left + right) / 2} y={(top + bottom) / 2 + size * 0.35}
    >
      {text}
    </text>
  );
}
