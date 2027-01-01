import { Clock, Diamond } from '@phosphor-icons/react';
import type { Moment } from '@/integration/health/health-contract';
import type { FillState } from './fill-model';
import {
  hourGroups, markDose, momentCards, openDose, setHour, timesFor, type FormPill, type HourGroup, type MomentCard,
} from './fill-pills';
import { Choice, Problem } from './FillParts';
import { atClock, clock } from './health-format';
import { InnerTabs } from './InnerTabs';
import { Status } from './Status';
import styles from './Fill.module.css';
import day from './TodayPanel.module.css';

export type FillTabProps = { fill: FillState; now: Date; onChange: (state: FillState) => void };

/** Pastillas: a tile for each moment, and in the open one two answers for each pill and one hour for the ones just marked. */
export function FillPills({ fill, now, opensAt, onChange }: FillTabProps & { opensAt: Moment | null }) {
  const cards = momentCards(fill, now);
  return (
    <InnerTabs
      name="momento"
      label="Momentos del día"
      className={`${day.moments} ${styles.moments}`}
      value={cards.some((card) => card.moment === opensAt) ? opensAt : cards[0]?.moment ?? null}
      tabs={cards.map((card) => ({
        id: card.moment,
        label: <><span>{card.label}</span> <Status word={card.word} /></>,
        panel: <Card card={card} fill={fill} now={now} onChange={onChange} />,
      }))}
    />
  );
}

function Card({ card, fill, now, onChange }: FillTabProps & { card: MomentCard }) {
  const hours = hourGroups(fill, card.moment, now);
  const timed = new Set(hours.flatMap((group) => group.pills.map((pill) => pill.itemId)));
  const pills = (list: FormPill[]) => list.map((pill) => (
    <Pill key={pill.itemId} pill={pill} isTimed={timed.has(pill.itemId)} fill={fill} onChange={onChange} />
  ));
  return (
    <div className={`${day.card} ${styles.rows}`} data-now={card.isNow || undefined}>
      <h2 className={styles.title}>{card.isNow ? `Ahora: ${card.label.toLowerCase()}` : card.label}</h2>
      {pills(card.pills)}
      {card.later.length > 0 && <h3 className={styles.title}>Entró en la lista después</h3>}
      {pills(card.later)}
      {card.gone.length > 0 && <h3 className={styles.title}>Ya no está en la lista</h3>}
      {pills(card.gone)}
      {hours.map((group) => (
        <Hour key={group.field} group={group} hasMany={card.pills.length + card.later.length + card.gone.length > 1} fill={fill} now={now} onChange={onChange} />
      ))}
    </div>
  );
}

/** `isTimed`: its hour is the one asked under the pills, so it is only shown there. */
function Pill({ pill, isTimed, fill, onChange }: Pick<FillTabProps, 'fill' | 'onChange'> & { pill: FormPill; isTimed: boolean }) {
  const { itemId, name, mark, time, saved, note, last } = pill;
  const dose = pill.moment === null ? pill.dose : `${pill.dose}, ${pill.moment}`;
  const answer = (state: 'TAKEN' | 'SKIPPED') => onChange(markDose(fill, itemId, mark === state ? null : state));
  const facts = [saved ?? (time && !isTimed && `tomada ${atClock(time)}`), last].filter(Boolean).join('; ');
  return (
    <div role="group" aria-label={`${name}, ${dose}`} className={styles.pill}>
      <p className={styles.name}>
        <span>{name} <span className={day.dose}>{dose}</span></span>
        {facts && <span className={styles.fact}>{facts}</span>}
      </p>
      <div className={styles.answers}>
        {saved
          ? <button type="button" className={styles.choice} onClick={() => onChange(openDose(fill, itemId))}>Cambiar</button>
          : (
            <>
              <Choice isOn={mark === 'TAKEN'} tone="taken" onTap={() => answer('TAKEN')}>Tomada</Choice>
              <Choice isOn={mark === 'SKIPPED'} tone="skipped" onTap={() => answer('SKIPPED')}>No tomó</Choice>
            </>
          )}
      </div>
      {note && <p className={styles.caution}><Diamond aria-hidden="true" weight="fill" className={styles.mark} /><span>{note}</span></p>}
    </div>
  );
}

/** The hour of one group of pills. Nobody has to say one: then it stays unknown. */
function Hour({ group, hasMany, fill, now, onChange }: FillTabProps & { group: HourGroup; hasMany: boolean }) {
  const { field, time: chosen } = group;
  const names = hasMany ? group.names : null;
  const set = (time: string | null) => onChange(setHour(fill, group, time));
  return (
    <div role="group" aria-label={names ? `¿A qué hora? ${names}` : '¿A qué hora?'} className={styles.pill}>
      <p className={styles.name}>
        <span>¿A qué hora?</span>
        {names && <span className={styles.fact}>{names}</span>}
      </p>
      <div className={styles.answers}>
        {timesFor(fill, now).now !== null && (
          // The clock at the tap, not the one of the last time the screen was drawn.
          <button type="button" className={styles.choice} onClick={() => set(timesFor(fill, new Date()).now)}>Ahora</button>
        )}
        <span className={styles.hour} data-chosen={chosen !== null || undefined}>
          <Clock aria-hidden="true" weight="bold" className={styles.mark} />
          <span aria-hidden="true">{chosen ? clock(chosen) : 'Otra hora'}</span>
          {/* The phone's own clock, over the words. */}
          <input
            type="time" aria-label="Otra hora" data-field={field} value={chosen ?? ''}
            onClick={(event) => { try { event.currentTarget.showPicker(); } catch { /* It opens by itself, or the hour is typed. */ } }}
            onChange={(event) => set(event.target.value || null)}
          />
        </span>
        {chosen && <button type="button" className={styles.link} aria-label="Quitar la hora" onClick={() => set(null)}>Quitar</button>}
      </div>
      <Problem field={field} />
    </div>
  );
}
