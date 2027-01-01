import Link from 'next/link';
import { RetryButton } from '../nutrition/RetryButton';
import { dated, saludPath } from './health-format';
import { InnerTabs } from './InnerTabs';
import type { LabPoint, LabSeries, LabsState, LabTile } from './labs-model';
import { PanelCard } from './PanelMessage';
import { PrintLink } from './PrintLink';
import { Status } from './Status';
import { SubHeader } from './SubHeader';
import { TrendChart } from './TrendChart';
import styles from './LabsPanel.module.css';
import segments from './segments.module.css';
import day from './TodayPanel.module.css';

const PATH = '/health/examenes';
/** `person` is the `?person=` value that links carry, or null; dates of the year of `today` go without it. */
type Common = { person: string | null; today: string | undefined };

/** Exámenes: one tile per test, or one test with its values. */
export function LabsPanel({ state, ...common }: Common & { state: LabsState }) {
  switch (state.kind) {
    case 'TILES':
      return <Tiles tiles={state.tiles} person={common.person} />;
    case 'ONE_TEST':
      return <OneTest state={state} {...common} />;
    case 'OTHER_TESTS':
      return <OtherTests state={state} {...common} />;
    case 'EMPTY':
      return (
        <PanelCard view="labs">
          <p className={day.verdict}>Todavía no hay exámenes.</p>
          <p>Se anotan en el chat con Olin.</p>
          <PrintLink sheet="medico" person={common.person}>Imprimir para el médico</PrintLink>
        </PanelCard>
      );
    case 'UNREADABLE':
      return (
        <PanelCard view="labs" role="alert">
          <p>No se pudieron leer los exámenes. Inténtalo de nuevo.</p>
          <RetryButton className={day.action} />
        </PanelCard>
      );
  }
}

function Tiles({ tiles, person }: { tiles: LabTile[]; person: string | null }) {
  return (
    <section lang="es" aria-label="Exámenes" className={day.day} data-testid="salud-labs">
      <ul className={styles.tiles}>
        {tiles.map((tile) => (
          <li key={tile.test}>
            <Link
              className={day.tile} href={saludPath(PATH, person, { examen: tile.test })} prefetch={false}
              data-urgent={tile.urgent || undefined}
            >
              <span className={styles.head}>
                <span className={day.tileTitle}>{tile.title}</span>{' '}
                <span className={day.note}>{tile.on}</span>
              </span>{' '}
              <span className={styles.result}><strong className={day.value}>{tile.value}</strong> {tile.unit}</span>{' '}
              {tile.word && <Status word={tile.word} />}
              {tile.range && <span className={day.note}>{tile.range}</span>}
              {tile.open && <>{' '}<Status word={{ tone: 'urgent', text: tile.open }} /></>}
            </Link>
          </li>
        ))}
      </ul>
      <p className={styles.hint}>Toca uno para ver cómo ha cambiado.</p>
      <PrintLink sheet="medico" person={person}>Imprimir para el médico</PrintLink>
    </section>
  );
}

function OneTest({ state: { title, test, all, series }, person, today }: Common & { state: Extract<LabsState, { kind: 'ONE_TEST' }> }) {
  const hidden = series.reduce((sum, one) => sum + one.hidden, 0);
  const total = hidden + series.reduce((sum, one) => sum + one.points.length, 0);
  return (
    <section lang="es" aria-label="Exámenes" className={day.day} data-testid="salud-labs">
      <SubHeader back={{ label: 'Todos', href: saludPath(PATH, person) }} title={title}>
        {series.length === 1 && (series[0].unit ?? 'Sin unidad')}
      </SubHeader>
      {series.length === 1
        ? <Series title={title} series={series[0]} today={today} />
        : (
          // Two units are two charts: a line from one to the other would say something false.
          <InnerTabs
            name="unidad" label="Unidades" className={segments.segments} value="1"
            tabs={series.map((one, index) => ({
              id: String(index + 1), label: one.unit ?? 'Sin unidad', panel: <Series title={title} series={one} today={today} />,
            }))}
          />
        )}
      <MoreLink all={all} hidden={hidden} total={total} open={{ examen: test }} person={person} />
    </section>
  );
}

function Series({ title, series, today }: { title: string; series: LabSeries; today: string | undefined }) {
  const newest = series.points.at(-1)!;
  const facts = [newest.range && `Rango del laboratorio: ${newest.range}`, series.limitNote].filter(Boolean);
  return (
    <div className={styles.series}>
      <div className={`${day.card} ${styles.chart}`}>
        <TrendChart title={title} series={series} limit={series.limit} today={today} />
      </div>
      <ul className={`${day.card} ${styles.list}`} aria-label={`Resultados de ${title}`}>
        {series.points.toReversed().map((point, index) => (
          <li key={index}><span>{dated(point.on, today)}</span> <Value point={point} /></li>
        ))}
      </ul>
      {facts.length > 0 && <ul className={day.facts}>{facts.map((fact, index) => <li key={index}>{fact}</li>)}</ul>}
    </div>
  );
}

function Value({ point }: { point: LabPoint }) {
  return (
    <span className={styles.value} data-urgent={point.urgent || undefined}>
      <span><strong>{point.text}</strong>{point.otherUnit && ` ${point.otherUnit}`}</span>{' '}
      {point.word && <Status word={point.word} />}
    </span>
  );
}

function OtherTests({ state: { tests, all, hidden }, person, today }: Common & { state: Extract<LabsState, { kind: 'OTHER_TESTS' }> }) {
  const total = hidden + tests.reduce((sum, one) => sum + one.points.length, 0);
  return (
    <section lang="es" aria-label="Exámenes" className={day.day} data-testid="salud-labs">
      <SubHeader back={{ label: 'Todos', href: saludPath(PATH, person) }} title="Otros" />
      {tests.map((one) => (
        <div key={one.name} className={day.card}>
          <h3 className={styles.name}>{one.name}</h3>
          <ul className={styles.list} aria-label={`Resultados de ${one.name}`}>
            {one.points.toReversed().map((point, index) => (
              <li key={index}>
                <span>{dated(point.on, today)}</span> <Value point={point} />
                {point.range && <span className={styles.range}>Rango del laboratorio: {point.range}</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <MoreLink all={all} hidden={hidden} total={total} open={{ examen: 'OTHER' }} person={person} />
    </section>
  );
}

function MoreLink({ all, hidden, total, open, person }: {
  all: boolean; hidden: number; total: number; open: Record<string, string>; person: string | null;
}) {
  if (hidden > 0) {
    return <Link className={`${day.action} ${styles.more}`} href={saludPath(PATH, person, { ...open, todos: '1' })} prefetch={false}>Ver todos ({total})</Link>;
  }
  return all ? <Link className={`${day.action} ${styles.more}`} href={saludPath(PATH, person, open)} prefetch={false}>Ver solo los últimos</Link> : null;
}
