'use client';

import { CaretRight, Diamond } from '@phosphor-icons/react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { CARE_SECTIONS } from '@/integration/health/health-contract';
import { PROFILE_KINDS } from '@/integration/person/profile-kinds';
import { ONE_PROFILE } from './choice-messages';
import type { Note } from './fill-flow';
import { Foot } from './FillFoot';
import {
  disagreement, KINDS, SECTIONS, sectionsWord, toggled, zoneName, type Choice, type ChoiceProblem,
} from './profile-choice-model';
import { SaludTabs } from './SaludTabs';
import type { ChoicePage } from './useChoiceFlow';
import { useZones } from './useZones';
import styles from './ProfileChoice.module.css';
import day from './TodayPanel.module.css';

/** Said on the choice and on both Perfil screens, until one choice sets both again. */
export function Disagreement({ text }: { text: string }) {
  return (
    <section aria-label="No coinciden" className={`${day.card} ${styles.notice}`} data-testid="profiles-disagree">
      <Diamond aria-hidden="true" weight="fill" className={styles.mark} />
      <p><strong>Nutrición y Salud no coinciden.</strong> {text}</p>
    </section>
  );
}

/** One question of the card: its words, its answer, and under them what is wrong with it. */
function Row({ field, label, help, problem, children }: {
  field: ChoiceProblem['field']; label: string; help?: string; problem: ChoiceProblem | null;
  children: (marks: { 'data-field': string; 'aria-invalid'?: true; 'aria-describedby'?: string }) => ReactNode;
}) {
  const id = useId();
  const wrong = problem?.field === field ? problem.text : null;
  const said = wrong ?? help;
  return (
    <div className={styles.row}>
      <label>
        <span>{label}</span>
        {children({ 'data-field': field, ...(wrong !== null && { 'aria-invalid': true }), ...(said && { 'aria-describedby': id }) })}
      </label>
      {said && <p id={id} className={wrong === null ? styles.help : styles.problem}>{said}</p>}
    </div>
  );
}

/** The three profiles, and what else each of them asks. `isBack`: from the list that a tap on its last row opened. */
export function ChoiceForm({ page, choice, problem, message, isPreparing, isBack, onChange: change, onReview, onOpenList }: {
  page: ChoicePage; choice: Choice; problem: ChoiceProblem | null; message: Note | null; isPreparing: boolean; isBack: boolean;
  onChange: (part: Partial<Choice>) => void; onReview: () => void; onOpenList: () => void;
}) {
  const zones = useZones();
  const name = useId();
  const list = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isBack) list.current?.focus();
  }, [isBack]);
  const differs = disagreement(page.facts);
  const hasMore = choice.kind === 'CARE' || choice.kind === 'PREGNANCY' || !page.facts.hasSettings;
  return (
    <section lang="es" aria-label="Perfil" className={day.day} data-testid="profile-choice">
      <SaludTabs view="today" tabs={[]} title="Perfil" />
      <p className={styles.lead}>{ONE_PROFILE}</p>
      {differs !== null && <Disagreement text={differs} />}
      <fieldset className={styles.kinds}>
        <legend className="visually-hidden">Perfil</legend>
        {PROFILE_KINDS.map((kind, index) => (
          <label key={kind} className={styles.kind}>
            <input
              type="radio" name={name} value={kind} checked={choice.kind === kind} data-field={index === 0 ? 'kind' : undefined}
              onChange={() => change({ kind })}
            />
            <span>
              <strong>{KINDS[kind].label}</strong>{' '}
              <span className={styles.about}>{KINDS[kind].about}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {hasMore && (
        <div className={`${day.card} ${styles.details}`}>
          {choice.kind === 'CARE' && (
            <>
              <Row field="label" label="¿Cuál?" problem={problem}>
                {(marks) => (
                  <input {...marks} type="text" autoComplete="off" value={choice.label} onChange={(event) => change({ label: event.target.value })} />
                )}
              </Row>
              <Row field="doctor" label="¿Qué médico lo ve?" help="Con «el» o «la»: el médico de cabecera." problem={problem}>
                {(marks) => (
                  <input {...marks} type="text" autoComplete="off" value={choice.doctor} onChange={(event) => change({ doctor: event.target.value })} />
                )}
              </Row>
              <div className={styles.row}>
                <button ref={list} type="button" className={styles.more} onClick={onOpenList}>
                  <span>¿Qué anotamos?</span>{' '}
                  <strong>{sectionsWord(choice.sections)} <CaretRight aria-hidden="true" weight="bold" size={14} /></strong>
                </button>
              </div>
            </>
          )}
          {choice.kind === 'PREGNANCY' && (
            <Row field="dueDate" label="Fecha prevista de parto" problem={problem}>
              {(marks) => <input {...marks} type="date" value={choice.dueDate} onChange={(event) => change({ dueDate: event.target.value })} />}
            </Row>
          )}
          {!page.facts.hasSettings && (
            <Row field="timezone" label="Zona horaria" help="Dice cuándo empieza el día." problem={problem}>
              {(marks) => (
                <select {...marks} value={choice.timezone} onChange={(event) => change({ timezone: event.target.value })}>
                  <option value="" disabled>Elige una</option>
                  {zones.all.map((zone) => <option key={zone} value={zone}>{zoneName(zone)}</option>)}
                </select>
              )}
            </Row>
          )}
        </div>
      )}
      <Foot note={message} page={page} main={{ label: isPreparing ? 'Preparando…' : 'Revisar', isBusy: isPreparing, onTap: onReview }} />
    </section>
  );
}

/** "¿Qué anotamos?": what the screens of Salud show besides what they show for everybody. */
export function ChoiceSections({ choice, onChange, onDone }: { choice: Choice; onChange: (part: Partial<Choice>) => void; onDone: () => void }) {
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    top.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section ref={top} tabIndex={-1} lang="es" aria-label="¿Qué anotamos?" className={`${day.day} ${styles.screen}`} data-testid="profile-sections">
      <h1 className={styles.title}>¿Qué anotamos?</h1>
      <p className={styles.lead}>Siempre: pastillas, presión, peso, síntomas, exámenes y citas.</p>
      <fieldset className={`${day.card} ${styles.sections}`}>
        <legend className="visually-hidden">Además</legend>
        {CARE_SECTIONS.map((section) => (
          <label key={section} className={styles.section}>
            <input type="checkbox" checked={choice.sections.includes(section)} onChange={() => onChange({ sections: toggled(choice.sections, section) })} />
            <span>
              <strong>{SECTIONS[section].label}</strong>{' '}
              <span className={styles.about}>{SECTIONS[section].about}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className={day.foot}>
        <button type="button" className={`${day.main} ${styles.done}`} data-main-button onClick={onDone}>Listo</button>
      </div>
    </section>
  );
}
