'use client';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { linePath, linePoints, nearestIndex, type Point } from './chart-geometry';
import { firstLabelAt, hasModifier } from './finance-view';
import styles from './finance.module.css';

/** `own`: you, this month, your spending. `other`: the market, the month before, family help. */
export type Tone = 'own' | 'other';

/** The names of the series, each beside its colour. */
export function Legend({ items }: { items: { name: string; tone: Tone }[] }) {
  return (
    <ul className={styles.legend}>
      {items.map(({ name, tone }) => <li key={name} data-tone={tone}>{name}</li>)}
    </ul>
  );
}

/** Before the chart is measured, and on the server: about a phone's card. The drawing scales until then. */
const FIRST_WIDTH = 320;

/** The width of the chart in pixels, so that one unit of the drawing is one pixel and text keeps its size. */
export function useWidth(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FIRST_WIDTH);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const measured = Math.round(entry.contentRect.width);
      // A closed tab measures zero: keep the last width. flushSync draws the new one in this same frame.
      if (measured > 0) flushSync(() => setWidth(measured));
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/**
 * What every chart shares: the drawing with its text alternative, and the value box. The box opens on the
 * place nearest to the pointer, or on focus with the arrow keys, Home and End. A new `key` closes it.
 */
export function ChartFrame({ frame, width, height, alt, stops, title, rows, children }: {
  frame: RefObject<HTMLDivElement | null>;
  width: number;
  height: number;
  alt: string;
  /** One per place on the x axis; `y` is the top of what is drawn there, `null` when nothing is. */
  stops: Point[];
  title: (place: number) => string;
  rows: (place: number) => { name: string; value: string; tone: Tone }[];
  children: (selected: number | null) => ReactNode;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const places = stops.flatMap((stop, i) => (stop.y === null ? [] : [i]));
  // The data may have changed under an open box.
  const selected = picked !== null && places.includes(picked) ? picked : null;

  const isOpen = picked !== null;
  useEffect(() => {
    if (!isOpen) return;
    // A finger may open the box without giving the chart the focus, so losing it is not enough to close.
    const chart = frame.current!;
    const pressElsewhere = (event: Event) => {
      if (!chart.contains(event.target as Node)) setPicked(null);
    };
    // Its tab was closed, maybe with Back and no press at all.
    const hidden = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === 0) setPicked(null);
    });
    document.addEventListener('pointerdown', pressElsewhere);
    hidden.observe(chart);
    return () => {
      document.removeEventListener('pointerdown', pressElsewhere);
      hidden.disconnect();
    };
  }, [isOpen, frame]);

  const pickAt = (event: PointerEvent<SVGSVGElement>) => {
    const shown = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - shown.left) / shown.width) * width;
    setPicked(places[nearestIndex(x, places.map((place) => stops[place]))] ?? null);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (hasModifier(event)) return;
    const last = places.length - 1;
    const at = selected === null ? last : places.indexOf(selected);
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setPicked(places[Math.min(last, Math.max(0, next))]);
  };

  // As far along the box as the place is along the chart, so the box never leaves the chart at either end.
  const along = selected === null ? 0 : (stops[selected].x / width) * 100;
  return (
    <div ref={frame} className={styles.chart}>
      <svg
        role="img"
        aria-label={alt}
        tabIndex={0}
        viewBox={`0 0 ${width} ${height}`}
        height={height}
        onPointerDown={pickAt}
        onPointerMove={pickAt}
        // The browser took the gesture to scroll the page: nobody asked for a value.
        onPointerCancel={() => setPicked(null)}
        // A finger that lifts also leaves: its value stays until a press elsewhere.
        onPointerLeave={(event) => event.pointerType === 'mouse' && setPicked(null)}
        onFocus={() => setPicked((place) => place ?? places[places.length - 1])}
        onBlur={() => setPicked(null)}
        onKeyDown={onKeyDown}
      >
        {children(selected)}
      </svg>
      <div aria-live="polite">
        {selected !== null && (
          <div
            className={styles.valueBox}
            style={{ left: `${along}%`, bottom: height - stops[selected].y! + 12, transform: `translateX(-${along}%)` }}
          >
            <p>{title(selected)}</p>
            {rows(selected).map(({ name, value, tone }) => (
              <p key={name} data-tone={tone}><span>{name}</span> <b>{value}</b></p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export interface Series {
  name: string;
  tone: Tone;
  /** One per place; `null` leaves a gap. */
  values: (number | null)[];
  /** What the value box and the text alternative say in a gap; without it the series is left out there. */
  gap?: string;
  /** Places drawn lighter. */
  lighter?: boolean[];
}

const HEIGHT = 190;
const AXIS = HEIGHT - 26;
/** Enough for a digit of the chart's text. */
const CHARACTER = 8;

/** One line per series over the same places and on the same scale. */
export function LineChart({ places, series, format, ends, zero = false, dots = false, endValues = false }: {
  /** The name of each place, for the value box and the text alternative. */
  places: string[];
  /** The one the chart is about goes last: it is drawn on top. */
  series: Series[];
  format: (value: number) => string;
  /** Under the axis, at each end. */
  ends: [string, string];
  zero?: boolean;
  dots?: boolean;
  /** Write the first and the last value of a single series beside its line; every place has a value. */
  endValues?: boolean;
}) {
  const [frame, width] = useWidth();
  const known = series.flatMap(({ values }) => values.filter((value) => value !== null));
  const low = Math.min(...known, ...(zero ? [0] : []));
  const high = Math.max(...known);
  const room = (high - low) * 0.1;
  const lastText = endValues ? format(known[known.length - 1]) : '';
  const box = {
    width, height: HEIGHT, top: endValues ? 24 : 12, bottom: HEIGHT - AXIS, left: 8, right: endValues ? lastText.length * CHARACTER + 14 : 8,
  };
  const lines = series.map((one) => ({
    ...one,
    points: linePoints(one.values, box, { zero, domain: [zero ? low : low - room, high + room] }),
  }));

  const stops = places.map((_, i) => {
    const tops = lines.flatMap(({ points }) => points[i].y ?? []);
    return { x: lines[0].points[i].x, y: tops.length ? Math.min(...tops) : null };
  });
  // In the order of the legend: the last one drawn is the first one named.
  const rows = (place: number) => [...lines].reverse().flatMap(({ name, tone, values, gap }) => {
    const value = values[place];
    const text = value === null ? gap : format(value);
    return text === undefined ? [] : [{ name, tone, value: text }];
  });
  const alt = places
    .map((place, i) => (stops[i].y === null ? null : `${place}: ${rows(i).map(({ name, value }) => `${name} ${value}`).join(', ')}`))
    .filter(Boolean).join('; ');

  return (
    <ChartFrame
      frame={frame} width={width} height={HEIGHT} alt={alt} stops={stops} title={(place) => places[place]} rows={rows}
    >
      {(selected) => (
        <>
          <line className={styles.axis} x1={0} x2={width} y1={AXIS} y2={AXIS} />
          {selected !== null && (
            <line className={styles.crosshair} x1={stops[selected].x} x2={stops[selected].x} y1={box.top} y2={AXIS} />
          )}
          {lines.map(({ name, tone, points, lighter }) => {
            const isLight = (i: number) => lighter?.[i] ?? false;
            const only = (keep: (i: number) => boolean) => points.map((point, i) => (keep(i) ? point : { ...point, y: null }));
            const alone = (i: number) => (points[i - 1]?.y ?? null) === null && (points[i + 1]?.y ?? null) === null;
            return (
              <g key={name} data-tone={tone}>
                {/* The lighter line reaches the full one on both sides, so the two never leave a gap. */}
                {lighter?.some(Boolean) && (
                  <path className={`${styles.line} ${styles.lighter}`} d={linePath(only((i) => isLight(i) || isLight(i - 1) || isLight(i + 1)))} />
                )}
                <path className={styles.line} d={linePath(only((i) => !isLight(i)))} />
                {points.map(({ x, y }, i) => (
                  y !== null && (dots || i === selected || alone(i) || (endValues && i === points.length - 1))
                    ? <circle key={i} className={styles.dot} cx={x} cy={y} r={i === selected ? 5 : 4} />
                    : null
                ))}
              </g>
            );
          })}
          {endValues && <EndValues points={lines[0].points} first={format(known[0])} last={lastText} />}
          {places.length > 1 && <text x={0} y={HEIGHT - 6}>{ends[0]}</text>}
          <text
            x={endValues || places.length === 1 ? stops[stops.length - 1].x : width}
            y={HEIGHT - 6}
            textAnchor={endValues || places.length === 1 ? 'middle' : 'end'}
          >
            {ends[1]}
          </text>
        </>
      )}
    </ChartFrame>
  );
}

function EndValues({ points, first, last }: { points: Point[]; first: string; last: string }) {
  const start = firstLabelAt(points, first.length * CHARACTER, AXIS - 4);
  const end = points[points.length - 1];
  return (
    <>
      {start !== null && <text x={start.x} y={start.y}>{first}</text>}
      <text className={styles.strong} x={end.x + 12} y={end.y! + 5}>{last}</text>
    </>
  );
}
