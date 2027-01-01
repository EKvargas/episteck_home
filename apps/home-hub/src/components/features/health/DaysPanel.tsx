import Link from 'next/link';
import type { HealthSummary } from '../../../integration/health/health-contract';
import { RetryButton } from '../nutrition/RetryButton';
import type { DaysState, DayTile, MealRow } from './days-model';
import { saludPath, setUpHref } from './health-format';
import { PanelCard, PanelMessage } from './PanelMessage';
import { SavedBy } from './SavedBy';
import { Status } from './Status';
import { SubHeader } from './SubHeader';
import { DayLayout, FillLink, SavedNote } from './TodayPanel';
import { AlertCard } from './UrgentBanner';
import styles from './DaysPanel.module.css';
import day from './TodayPanel.module.css';

const PATH = '/health/dias';
type Common = { person: string | null };
const weekPath = (back: number, person: string | null) => saludPath(PATH, person, back === 0 ? {} : { semana: String(back) });

/**
 * Días: seven days, or one of them. `person` is the `?person=` value that links carry, or null.
 * `saved` is said to the one who just saved the day that is open.
 */
export function DaysPanel({ state, summary, signInHref, person, saved = null }: Common & {
  state: DaysState; summary: HealthSummary; signInHref: string; saved?: string | null;
}) {
  switch (state.kind) {
    case 'WEEK':
      return <Week state={state} person={person} />;
    case 'DAY':
    case 'MEALS':
    case 'DAY_NO_DATA':
      return <OneDay state={state} summary={summary} person={person} saved={saved} />;
    case 'UNREADABLE':
      return (
        <PanelCard view="days" role="alert">
          <p>No se pudieron leer estos días. Inténtalo de nuevo.</p>
          <RetryButton className={day.action} />
        </PanelCard>
      );
    case 'EMPTY':
    case 'NOT_SET_UP':
      return <PanelMessage view="days" kind={state.kind} signInHref={signInHref} setUp={setUpHref(summary, person)} />;
  }
}

function Week({ state: { back, label, tiles }, person }: Common & { state: Extract<DaysState, { kind: 'WEEK' }> }) {
  return (
    <section lang="es" aria-label="Días" className={day.day} data-testid="salud-days">
      <h2 className={day.verdict}>{label}</h2>
      <ul className={`${day.card} ${styles.week}`}>
        {tiles.map((tile) => (
          <li key={tile.date}>
            {/* Today is on its own tab, where it goes on. */}
            <Link href={tile.isToday ? saludPath('/health', person) : saludPath(PATH, person, { dia: tile.date })} prefetch={false}>
              <span className={styles.name}>{tile.name}{tile.isToday && ', hoy'}</span>{' '}
              <Words tile={tile} />
              {tile.state === 'SAVED' && tile.warning && (
                <>{' '}<span className={styles.warning}><Status word={{ tone: 'urgent', text: tile.warning }} /></span></>
              )}
            </Link>
          </li>
        ))}
      </ul>
      <nav aria-label="Semanas" className={styles.weeks}>
        <Link className={day.action} href={weekPath(back + 1, person)} prefetch={false}>
          <span aria-hidden="true">‹&nbsp;</span>Semana anterior
        </Link>
        {back > 0 && <Link className={day.action} href={weekPath(0, person)} prefetch={false}>Esta semana</Link>}
      </nav>
    </section>
  );
}

function Words({ tile }: { tile: DayTile }) {
  if (tile.state === 'NO_DATA') return <span className={styles.words}><Status word={{ tone: 'plain', text: 'sin datos' }} /></span>;
  return (
    <span className={styles.words}>
      {tile.pills && <span>{tile.pills}</span>}{' '}
      {tile.unmarked && <Status word={{ tone: 'missing', text: tile.unmarked }} />}
    </span>
  );
}

/** What was eaten, in the words of whoever noted it. */
const Meals = ({ meals }: { meals: MealRow[] }) => (
  <section className={`${day.card} ${styles.meals}`} aria-label="Comidas">
    <h3>Comidas</h3>
    <ul>
      {meals.map(({ name, text }) => (
        <li key={name}><span className={styles.name}>{name}</span>{' '}<span data-empty={text === null || undefined}>{text ?? 'sin anotar'}</span></li>
      ))}
    </ul>
  </section>
);

function OneDay({ state, summary, person, saved }: Common & {
  state: Extract<DaysState, { kind: 'DAY' | 'MEALS' | 'DAY_NO_DATA' }>; summary: HealthSummary; saved: string | null;
}) {
  const { date } = state;
  const isToday = state.kind === 'MEALS' && state.isToday;
  const fill = {
    label: isToday ? 'Llenar el día' : 'Llenar este día', href: saludPath('/health/llenar', person, isToday ? {} : { dia: date }),
  };
  return (
    <section lang="es" aria-label="Días" className={day.day} data-testid="salud-days">
      <SubHeader
        back={{ label: 'Semana', href: weekPath(state.back, person) }} title={state.name}
        note={state.kind !== 'DAY_NO_DATA' && <SavedBy saved={state.saved} />}
      >
        {/* Apart from the rest: a text of any length leaves the day on its screen. */}
        {state.kind === 'DAY' && state.hasMeals && <Part href={saludPath(PATH, person, { dia: date, parte: 'comidas' })}>Comidas</Part>}
        {state.kind === 'MEALS' && (isToday
          ? <Part href={saludPath('/health', person)}>Hoy</Part>
          : <Part href={saludPath(PATH, person, { dia: date })}>El día</Part>)}
      </SubHeader>
      {saved && <SavedNote text={saved} />}
      {state.kind !== 'DAY_NO_DATA' && state.warnings.length > 0 && (
        <AlertCard label="Avisos de ese día" alerts={state.warnings} summary={summary} hasCall={!state.isCallOnTop} />
      )}
      {state.kind === 'DAY' ? <DayLayout model={state.model} fill={fill} /> : (
        <>
          {state.kind === 'MEALS' ? <Meals meals={state.meals} /> : (
            <p className={day.card}><strong>Sin datos.</strong> Nadie guardó este día.</p>
          )}
          {state.canFill && <FillLink {...fill} />}
        </>
      )}
    </section>
  );
}

/** The other part of the same day. */
const Part = ({ href, children }: { href: string; children: string }) => (
  <Link className={styles.part} href={href} prefetch={false}>{children}</Link>
);
