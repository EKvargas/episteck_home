'use client';

import { Diamond } from '@phosphor-icons/react';
import type { HealthDraft } from '@/integration/health/health-contract';
import { canSayYes, yesLabel } from './fill-flow';
import { joinAlerts } from './fill-messages';
import { reviewModel, type Review } from './fill-review';
import { FillFoot } from './FillFoot';
import { FillHeader } from './FillParts';
import { localClock, type UrgentAlert } from './today-model';
import { AlertCard } from './UrgentBanner';
import type { FillPage } from './useFillDay';
import type { FillFlow } from './useFillFlow';
import { useReviewLook } from './useReviewLook';
import styles from './Fill.module.css';
import day from './TodayPanel.module.css';

/** "¿Está bien?": what the service would save, how the day would be then, and what is still open. */
export function FillReview({ page, flow, draft, now, hasRest, unsaved }: {
  page: FillPage; flow: FillFlow; draft: HealthDraft; now: Date;
  /** "Esto habías anotado" is listed in the form. It is not in this draft, and after a yes it is gone. */
  hasRest: boolean;
  /** The warnings about what was entered before and is not in this draft. */
  unsaved: UrgentAlert[];
}) {
  const { fill, name, step } = flow;
  const { lines, day: facts, missed, alerts: own } = reviewModel({ state: fill, draft, facts: page.facts, sections: page.sections, now });
  const alerts = joinAlerts(own, unsaved);
  const { top, isSeen } = useReviewLook(draft.draftId);
  const isCorrectable = step.at === 'REVIEW' || step.at === 'RENEWING';
  return (
    <section ref={top} tabIndex={-1} lang="es" aria-label="¿Está bien?" className={`${day.day} ${styles.form} ${styles.review}`} data-testid="fill-review">
      <FillHeader title="¿Está bien?" date={draft.key} today={localClock(now, fill.timezone).date} name={name} />
      {alerts.length > 0 && <AlertCard label="Avisos urgentes" alerts={alerts} summary={page.facts} />}
      {/* Before the long list: under it nobody would see that a pill is still open. */}
      <Missed missed={missed} />
      <section aria-label="Vas a guardar" className={`${day.card} ${styles.lines}`}>
        <h2 className={styles.title}>Vas a guardar</h2>
        <ul>
          {lines.map((line, index) => (
            // Two of them can read the same, so the place is the key.
            <li key={index}>
              <span>{line.what}</span>{' '}
              <strong>{line.value}</strong>
              {line.before && <span className={styles.before}>antes: {line.before}</span>}
            </li>
          ))}
        </ul>
        {hasRest && <p className={styles.rest}>Lo de «Esto habías anotado» que no está aquí no se guarda.{isCorrectable && ' Para verlo, toca Corregir.'}</p>}
      </section>
      <DayAfter facts={facts} />
      <FillFoot
        note={flow.message}
        page={page}
        side={isCorrectable ? { label: 'Corregir', onTap: flow.correct } : undefined}
        main={{
          label: yesLabel(step),
          isBusy: !canSayYes(step) || !isSeen,
          onTap: () => void flow.confirm(),
        }}
      />
    </section>
  );
}

function DayAfter({ facts }: { facts: Review['day'] }) {
  if (facts.length === 0) return null;
  return (
    <section aria-label="El día queda así" className={`${day.card} ${styles.lines}`}>
      <h2 className={styles.title}>El día queda así</h2>
      <ul>{facts.map((fact, index) => <li key={index}><span>{fact.title}</span> <strong>{fact.value}</strong></li>)}</ul>
    </section>
  );
}

function Missed({ missed }: { missed: Review['missed'] }) {
  if (missed.length === 0) return null;
  return (
    <ul className={`${day.card} ${day.notes}`} aria-label="Pastillas sin marcar">
      {missed.map(({ names, advice }, index) => (
        <li key={index}>
          <Diamond aria-hidden="true" weight="fill" className={day.mark} />
          <span><strong>{names}.</strong> {advice}</span>
        </li>
      ))}
    </ul>
  );
}
