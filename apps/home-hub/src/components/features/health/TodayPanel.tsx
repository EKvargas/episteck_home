import { Check, Diamond } from '@phosphor-icons/react/ssr';
import Link from 'next/link';
import { Fragment } from 'react';
import { shortDate } from '../../../integration/nutrition/nutrition-format';
import { saludPath } from './health-format';
import { InnerTabs } from './InnerTabs';
import { PanelMessage } from './PanelMessage';
import { Status } from './Status';
import type { MomentView, PlanNote, PressureBar, Tile, TodayModel, TodayState } from './today-model';
import styles from './TodayPanel.module.css';

/** Hoy. `person` is the `?person=` value that links carry, or null. `saved` is said to the one who just saved the day. `setUp`: see PanelMessage. */
export function TodayPanel({ state, signInHref, person = null, saved = null, setUp = null }: {
  state: TodayState; signInHref: string; person?: string | null; saved?: string | null; setUp?: string | null;
}) {
  if (state.kind !== 'TODAY') return <PanelMessage view="today" kind={state.kind} signInHref={signInHref} setUp={setUp} />;
  return (
    <section lang="es" aria-label="Hoy" className={styles.day} data-testid="salud-today">
      {saved && <SavedNote text={saved} />}
      <DayLayout model={state.model} fill={{ label: 'Llenar el día', href: saludPath('/health/llenar', person) }} />
    </section>
  );
}

/** The first thing to see after a save. */
export const SavedNote = ({ text }: { text: string }) => (
  <p role="status" className={styles.saved} data-testid="saved-note"><Check aria-hidden="true" weight="bold" className={styles.mark} /><span>{text}</span></p>
);

/** One day, of today or before: the parts of a screen with its one action under them, where there is one. */
export function DayLayout({ model, fill }: { model: TodayModel; fill: { label: string; href: string } }) {
  const facts = [model.missingLimits, ...model.footnotes].filter((fact) => fact !== null);
  return (
    <>
      {model.pregnancy && (
        <p className={`${styles.card} ${styles.pregnancy}`} data-testid="pregnancy">
          {model.pregnancy.weeks && <strong>{model.pregnancy.weeks}</strong>}{' '}
          <span>Fecha prevista: {model.pregnancy.dueDate}</span>
        </p>
      )}
      <div className={styles.first}>
        <p className={styles.verdict} data-testid="verdict">{model.verdict}</p>
        {model.alsoToday && <p className={styles.also}>{model.alsoToday}</p>}
      </div>
      <Notes label="Cambios en la lista de pastillas" notes={model.changes} />
      {model.moments.length > 0 && (
        <InnerTabs
          name="momento"
          label="Momentos del día"
          className={model.now ? `${styles.moments} ${styles.panelFirst}` : styles.moments}
          value={model.now}
          tabs={model.moments.map((one) => ({
            id: one.moment,
            label: <><span>{one.label}</span> <Status word={one.word} /></>,
            panel: <Pills view={one} />,
          }))}
        />
      )}
      <ul className={model.compact ? `${styles.tiles} ${styles.compact}` : styles.tiles}>
        {model.tiles.map((tile) => <TileCard key={tile.title} tile={tile} />)}
      </ul>
      <Notes label="Pastillas que revisar" notes={model.notes} />
      {facts.length > 0 && <ul className={styles.facts}>{facts.map((fact, index) => <li key={index}>{fact}</li>)}</ul>}
      {model.canFill && <FillLink {...fill} />}
    </>
  );
}

/** The one action of a day. */
export function FillLink({ label, href }: { label: string; href: string }) {
  return (
    <div className={styles.foot}>
      <Link className={styles.main} href={href} prefetch={false} data-main-button>{label}</Link>
    </div>
  );
}

function Notes({ label, notes }: { label: string; notes: PlanNote[] }) {
  if (notes.length === 0) return null;
  return (
    <ul className={`${styles.card} ${styles.notes}`} aria-label={label}>
      {notes.map((note, index) => (
        <li key={index}>
          <Diamond aria-hidden="true" weight="fill" className={styles.mark} />
          <span><strong>{note.name}</strong> {note.text}</span>
        </li>
      ))}
    </ul>
  );
}

function Pills({ view }: { view: MomentView }) {
  const isNow = view.state === 'NOW';
  return (
    <div className={styles.card} data-now={isNow || undefined}>
      <p className={styles.pillsTitle}>
        <span>{isNow ? `Ahora: ${view.label.toLowerCase()}` : view.label}</span>
        {view.panelWord && <Status word={view.panelWord} />}
      </p>
      <ul className={styles.pills}>
        {view.pills.map((pill) => (
          <li key={pill.itemId}>
            <span>{pill.name} <span className={styles.dose}>{pill.dose}</span></span>
            {pill.word && <Status word={pill.word} />}
            {pill.note && <span className={styles.pillNote}>{pill.note}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function TileCard({ tile }: { tile: Tile }) {
  // Where a pressure does not fit it goes on after the "/": "162/10" with a "1" under it is another pressure.
  const parts = tile.value?.split('/');
  return (
    <li className={styles.tile} data-wide={tile.title === 'Síntomas' || undefined}>
      <span className={styles.tileTitle}>{tile.title}</span>{' '}
      {parts && (
        <strong className={styles.value}>
          {parts.map((part, index) => <Fragment key={index}>{index > 0 && <>/<wbr /></>}{part}</Fragment>)}
        </strong>
      )}{' '}
      {tile.note !== null && <span className={styles.note}>{tile.note}</span>}
      {tile.bars && tile.bars.length > 1 && <PressureBars bars={tile.bars} />}
    </li>
  );
}

const DAYS = 7;
const SLOT = 13;
const HEIGHT = 22;

/** One bar a day, from the low number to the high one, on the scale of these days. A day without a reading is a dot. */
function PressureBars({ bars }: { bars: PressureBar[] }) {
  const top = Math.max(...bars.map((bar) => bar.systolic));
  const bottom = Math.min(...bars.map((bar) => bar.diastolic));
  const y = (value: number) => 3 + ((top - value) / (top - bottom)) * (HEIGHT - 6);
  return (
    <>
      <svg className={styles.bars} viewBox={`0 0 ${SLOT * DAYS} ${HEIGHT}`} aria-hidden="true">
        {Array.from({ length: DAYS }, (_, slot) => {
          const x = (slot + 0.5) * SLOT;
          const bar = bars.find((one) => one.slot === slot);
          return bar
            ? <line key={slot} x1={x} x2={x} y1={y(bar.systolic)} y2={y(bar.diastolic)} />
            : <circle key={slot} cx={x} cy={HEIGHT / 2} r="1.5" />;
        })}
      </svg>
      <span className="visually-hidden">
        Estos días: {bars.map((bar) => `${shortDate(bar.on)} ${bar.systolic}/${bar.diastolic}`).join(', ')}
      </span>
    </>
  );
}
