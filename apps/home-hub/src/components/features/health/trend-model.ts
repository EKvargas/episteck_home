import type { ChartLayout } from './chart-layout.ts';
import { dated } from './health-format.ts';
import type { LabPoint } from './labs-model.ts';

// Which results a trend chart shows, and the words for those it does not show. Pure: it draws nothing.

/** With more points the values would no longer be readable on a phone. */
const MOST = 12;

type Drawn = LabPoint & { value: number };

const drawable = (points: LabPoint[]): Drawn[] => points.filter((point): point is Drawn => point.value !== null);

/** The newest results that are surely a number, and any older one that still asks for a call. Oldest first. */
export function trendPoints(points: LabPoint[]): Drawn[] {
  const numbers = drawable(points);
  return numbers.filter((point, index) => point.urgent || index >= numbers.length - MOST);
}

const onlyInList = (count: number, one: string, more: string): string | false => (
  count > 0 && (count === 1 ? `1 ${one}: está solo en la lista.` : `${count} ${more}: están solo en la lista.`)
);

/**
 * What the chart does not show of these results. `leftOut` counts the ones without a text beside their point. `hasList`
 * is false where the results are not in a list near the chart: then `trendWords` says them.
 */
export function trendNotes(points: LabPoint[], leftOut: number, hasList = true): string[] {
  const numbers = drawable(points);
  const shown = trendPoints(points).length;
  return [
    // True of "<0,5" and also of "1,234", a number that nobody can read for sure.
    hasList && onlyInList(points.length - numbers.length, 'resultado no se puede dibujar', 'resultados no se pueden dibujar'),
    shown < numbers.length
      && `El gráfico muestra los ${MOST} más recientes${shown > MOST ? ' y los que todavía piden llamar al médico' : ''}.`,
    hasList && onlyInList(leftOut, 'valor no cabe en el gráfico', 'valores no caben en el gráfico'),
  ].filter((note) => note !== false);
}

/**
 * The results that the drawing alone does not say, for a chart without a list: the ones with a word about them, with a
 * date or a value that found no room, and the ones that cannot be drawn. `chart` is how it was drawn, null when it was not.
 */
export function trendWords(points: LabPoint[], chart: Pick<ChartLayout, 'dates' | 'bare'> | null, today: string | undefined): string[] {
  const named = new Set(chart?.dates.flatMap((date) => date.days));
  const drawn = new Set<LabPoint>(trendPoints(points));
  const isClear = (point: LabPoint) => (
    point.word === null && named.has(point.on) && !chart?.bare.some((one) => one.on === point.on && one.value === point.value)
  );
  const said = points.filter((point) => (point.value === null ? true : drawn.has(point) && !isClear(point)));
  return [...new Set(said.map(({ on, text, otherUnit, value, word }) => {
    const about = [[text, otherUnit].filter(Boolean).join(' '), value === null && 'no se puede dibujar', word?.text];
    return `${dated(on, today)}: ${about.filter(Boolean).join(', ')}`;
  }))];
}
