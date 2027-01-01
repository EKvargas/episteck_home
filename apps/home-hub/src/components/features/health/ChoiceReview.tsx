'use client';

import { Check } from '@phosphor-icons/react';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ProfileDraft } from './choice-client';
import type { ChoiceStep } from './choice-flow';
import { Foot } from './FillFoot';
import { saludPath } from './health-format';
import { KINDS, reviewOf, type ReviewLine } from './profile-choice-model';
import type { ChoiceFlowState, ChoicePage } from './useChoiceFlow';
import fill from './Fill.module.css';
import styles from './ProfileChoice.module.css';
import day from './TodayPanel.module.css';

/** The yes is where "Revisar" was: the second tap of a double one must not change a profile that nobody looked at. */
const LOOK_MS = 500;
const BUSY: Partial<Record<ChoiceStep['at'], string>> = { SAVING: 'Guardando…', RENEWING: 'Preparando…' };

/** A new view in the place of the form starts at its top, and is read aloud from there. `is`: a new one is a new view. */
function useTop(is: string) {
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    top.current?.focus({ preventScroll: true });
  }, [is]);
  return top;
}

function Heading({ title, name }: { title: string; name: string | null }) {
  return (
    <header>
      <h1 className={styles.title}>{title}</h1>
      {name && <p className={fill.whose} data-testid="whose">El perfil de {name}</p>}
    </header>
  );
}

/** What changes in one area, or that nothing does. */
function Area({ name, isSame, children }: { name: 'Nutrición' | 'Salud'; isSame: boolean; children: ReactNode }) {
  return (
    <section aria-label={name} className={`${day.card} ${fill.lines}`} data-testid={`review-${name === 'Salud' ? 'health' : 'nutrition'}`}>
      <h2 className={fill.title}>{name}</h2>
      {isSame ? <p className={styles.same}>{name} no cambia.</p> : <ul>{children}</ul>}
    </section>
  );
}

const Line = ({ what, value, before }: ReviewLine) => (
  <li><span>{what}</span>{' '}<strong>{value}</strong>{before && <span className={fill.before}>antes: {before}</span>}</li>
);

/** "¿Está bien?": what a yes changes in Nutrición and in Salud, and nothing else. */
export function ChoiceReview({ page, flow, draft, onCorrect }: {
  page: ChoicePage; flow: ChoiceFlowState; draft: ProfileDraft; onCorrect: (() => void) | null;
}) {
  const { step, name } = flow;
  const { nutrition, health, keeps } = reviewOf(draft, flow.sentZone);
  const [seenDraft, setSeenDraft] = useState<string | null>(null);
  const top = useTop(draft.draftId);
  useEffect(() => {
    const timer = setTimeout(() => setSeenDraft(draft.draftId), LOOK_MS);
    return () => clearTimeout(timer);
  }, [draft.draftId]);
  /** The last yes can never go through: what is left is the form. */
  const isFinal = step.at === 'REVIEW' && step.next === 'CORRECT';
  const yes = step.at === 'REVIEW' && step.next === 'AGAIN' ? 'Reintentar' : 'Sí, cambiar';
  return (
    <section ref={top} tabIndex={-1} lang="es" aria-label="¿Está bien?" className={`${day.day} ${styles.screen}`} data-testid="profile-review">
      <Heading title="¿Está bien?" name={name} />
      <Area name="Nutrición" isSame={nutrition.length === 0}>
        {nutrition.map((line) => <li key={line}><span>{line}</span></li>)}
      </Area>
      <Area name="Salud" isSame={health.length === 0}>{health.map((line) => <Line key={line.what} {...line} />)}</Area>
      {keeps && <p className={styles.lead}>{keeps}</p>}
      <Foot
        note={flow.message}
        page={page}
        side={onCorrect && !isFinal ? { label: 'Corregir', onTap: onCorrect } : undefined}
        main={onCorrect && isFinal ? { label: 'Corregir', onTap: onCorrect } : {
          label: BUSY[step.at] ?? yes,
          isBusy: step.at !== 'REVIEW' || seenDraft !== draft.draftId,
          onTap: () => void flow.confirm(),
        }}
      />
    </section>
  );
}

/** Both areas have it. `isFound`: they had it already when the review was made again. */
export function ChoiceSaved({ page: { person }, flow: { name }, draft, isFound }: {
  page: ChoicePage; flow: ChoiceFlowState; draft: ProfileDraft; isFound: boolean;
}) {
  const top = useTop(draft.draftId);
  return (
    <section ref={top} tabIndex={-1} lang="es" aria-label={isFound ? 'Perfil' : 'Guardado'} className={`${day.day} ${styles.screen}`} data-testid="profile-saved">
      <Heading title="Perfil" name={name} />
      <p className={day.saved} role="status">
        <Check aria-hidden="true" weight="bold" className={day.mark} />{isFound ? 'Nutrición y Salud ya tienen este perfil.' : 'Guardado en Nutrición y Salud'}
      </p>
      <div className={`${day.card} ${day.message}`}>
        <p className={day.verdict}>{KINDS[draft.after.kind].label}</p>
        <p>{KINDS[draft.after.kind].about}</p>
        <div className={fill.buttons}>
          <Link className={day.action} href={saludPath('/health', person)} prefetch={false}>Ver Salud</Link>
          <Link className={day.action} href={saludPath('/nutrition/hoy', person)} prefetch={false}>Ver Nutrición</Link>
        </div>
      </div>
    </section>
  );
}
