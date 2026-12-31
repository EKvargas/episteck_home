/** Geometry of the finance charts, in the units of an SVG box. Every input gives finite values inside the box. */

export interface Box {
  width: number;
  height: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** `y` is `null` where there is no value. */
export interface Point {
  x: number;
  y: number | null;
}

export interface Bar {
  x: number;
  width: number;
  lower: { y: number; height: number };
  upper: { y: number; height: number };
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The box inside its margins; margins larger than the box leave nothing, never a negative size. */
function inner({ width, height, top, right, bottom, left }: Box) {
  const x = clamp(left, 0, width);
  const y = clamp(top, 0, height);
  return { x, y, width: clamp(width - right, x, width) - x, height: clamp(height - bottom, y, height) - y };
}

/**
 * One point per value, evenly spread. `zero` keeps 0 in the scale; `domain` gives two series the same scale
 * and holds values outside it at the edge.
 */
export function linePoints(
  values: (number | null)[], box: Box, opts: { zero: boolean; domain?: [number, number] },
): Point[] {
  const area = inner(box);
  const known = values.filter((v): v is number => v !== null && Number.isFinite(v));
  const scale = opts.domain ?? (opts.zero ? [0, ...known] : known);
  const low = scale.reduce((a, b) => Math.min(a, b), Infinity);
  const high = scale.reduce((a, b) => Math.max(a, b), -Infinity);
  // Halves, so that the span of two huge values does not overflow.
  const span = high / 2 - low / 2;
  // A flat series sits on the baseline when the scale starts at zero, else in the middle.
  const flat = opts.zero && low === 0 ? 0 : 0.5;
  return values.map((value, i) => ({
    x: area.x + area.width * (values.length === 1 ? 0.5 : i / (values.length - 1)),
    y: value === null || !Number.isFinite(value)
      ? null
      : area.y + area.height * (1 - (span > 0 ? clamp((value / 2 - low / 2) / span, 0, 1) : flat)),
  }));
}

const coordinate = (value: number) => Math.round(value * 100) / 100;

/** The `d` of an SVG path. A gap ends the line; the next value starts a new one. */
export function linePath(points: Point[]): string {
  return points
    .map(({ x, y }, i) => (y === null ? '' : `${i > 0 && points[i - 1].y !== null ? 'L' : 'M'}${coordinate(x)} ${coordinate(y)}`))
    .join('');
}

/** Index of the point closest to `x`, with or without a value; -1 without points. */
export function nearestIndex(x: number, points: Point[]): number {
  let best = -1;
  points.forEach((point, i) => {
    if (best < 0 || Math.abs(point.x - x) < Math.abs(points[best].x - x)) best = i;
  });
  return best;
}

/**
 * One bar of two parts per row, `[lower, upper]`, all on one scale from zero. `gap` separates the two parts
 * and, in a narrow box, the bars. A negative value counts as zero.
 */
export function stackedBars(rows: [number, number][], box: Box, opts: { gap: 2; maxWidth: 64 }): Bar[] {
  const area = inner(box);
  // Halves, as above.
  const half = (value: number) => (Number.isFinite(value) && value > 0 ? value / 2 : 0);
  const halves = rows.map(([lower, upper]) => [half(lower), half(upper)]);
  const max = halves.reduce((m, [lower, upper]) => Math.max(m, lower + upper), 0);
  const gap = Math.min(opts.gap, area.height);
  const slot = area.width / Math.max(rows.length, 1);
  const width = clamp(slot - opts.gap, 0, opts.maxWidth);
  const baseline = area.y + area.height;
  return halves.map(([lower, upper], i) => {
    const size = (value: number) => (max > 0 ? (value / max) * (area.height - gap) : 0);
    const low = { y: baseline - size(lower), height: size(lower) };
    const highY = low.y - (low.height > 0 && upper > 0 ? gap : 0) - size(upper);
    return {
      x: area.x + slot * i + (slot - width) / 2,
      width,
      lower: low,
      upper: { y: Math.max(area.y, highY), height: size(upper) },
    };
  });
}
