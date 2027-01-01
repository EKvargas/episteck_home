'use client';

import { Check } from '@phosphor-icons/react';
import { useId, type ReactNode } from 'react';
import { useAppContext } from '@/components/providers/AppProvider';
import type { HealthDraft } from '@/integration/health/health-contract';
import { canSayYes, yesLabel } from './fill-flow';
import { FillFoot } from './FillFoot';
import { needsName, reviewLines, type EntryField, type QuestionRecord } from './question-model';
import { Answer } from './QuestionsPanel';
import { localClock } from './today-model';
import { useQuestionFlow, type QuestionFlow, type QuestionPage } from './useQuestionFlow';
import { useReviewLook } from './useReviewLook';
import fill from './Fill.module.css';
import sub from './SubHeader.module.css';
import day from './TodayPanel.module.css';
import styles from './QuestionsPanel.module.css';

/** One question: a new one, or who asks it and what the doctor said. Nothing is saved before its review and a yes. */
export function QuestionForm({ id, record, page, onClose }: {
  id: string; record: QuestionRecord | null; page: QuestionPage; onClose: () => void;
}) {
  const { viewer } = useAppContext();
  const flow = useQuestionFlow(id, record, page);
  const { entry, step, change } = flow;
  if ('draft' in step) return <QuestionReview draft={step.draft} record={record} flow={flow} page={page} />;

  const { date: today } = localClock(new Date(), page.timezone);
  const asks = record?.payload.asks ?? null;
  const isBusy = step.at !== 'ENTRY' || flow.isReading;
  return (
    <section lang="es" aria-label={record ? 'Una pregunta' : 'Nueva pregunta'} className={styles.part} data-testid="question-form">
      <div className={sub.row}>
        <button type="button" className={`${sub.back} ${styles.back}`} onClick={onClose}>
          <span aria-hidden="true">‹ </span><span>Preguntas</span>
        </button>
        <h2 className={sub.title} tabIndex={-1} data-opened>{record ? 'Una pregunta' : 'Nueva pregunta'}</h2>
        <span className={sub.fact} />
      </div>
      <div className={`${day.card} ${styles.fields}`}>
        {record ? (
          <>
            <p className={`${styles.text} ${styles.question}`}>{record.payload.text}</p>
            {asks && <p className={styles.title}>Pregunta {asks}</p>}
            <Answer record={record} today={today} />
          </>
        ) : (
          <Field name="text" label="Tu pregunta" flow={flow}>
            {(props) => <textarea {...props} rows={3} value={entry.text} onChange={({ target }) => change({ text: target.value })} />}
          </Field>
        )}
        {(asks === null || entry.isMine) && (
          <button type="button" className={`${fill.choice} ${styles.mine}`} aria-pressed={entry.isMine} onClick={() => change({ isMine: !entry.isMine })}>
            {entry.isMine && <Check aria-hidden="true" weight="bold" className={fill.mark} />}
            <span>Yo pregunto</span>
          </button>
        )}
        {entry.isMine && needsName(viewer.name) && (
          <Field name="name" label="Tu nombre" flow={flow}>
            {(props) => <input {...props} type="text" autoComplete="given-name" value={entry.name} onChange={({ target }) => change({ name: target.value })} />}
          </Field>
        )}
      </div>
      {record && (
        <div className={`${day.card} ${styles.fields}`}>
          <Field name="answer" label="Lo que dijo el médico" flow={flow}>
            {(props) => <textarea {...props} rows={3} value={entry.answer} onChange={({ target }) => change({ answer: target.value })} />}
          </Field>
          <Field name="on" label="¿Qué día lo dijo?" flow={flow}>
            {(props) => <input {...props} type="date" max={today} value={entry.on} onChange={({ target }) => change({ on: target.value })} />}
          </Field>
        </div>
      )}
      <FillFoot
        note={flow.message} page={page}
        main={{ label: step.at === 'PREPARING' ? 'Preparando…' : flow.isReading ? 'Leyendo…' : 'Revisar', isBusy, onTap: flow.review }}
      />
    </section>
  );
}

type FieldProps = { id: string; 'data-field': EntryField; 'aria-invalid'?: true; 'aria-describedby'?: string };

/** A field under its words, and what is wrong with it. */
function Field({ name, label, flow: { problem }, children }: {
  name: EntryField; label: string; flow: QuestionFlow; children: (props: FieldProps) => ReactNode;
}) {
  const id = useId();
  const wrong = problem?.field === name ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-problem` } : {};
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      {children({ id, 'data-field': name, ...wrong })}
      {problem?.field === name && <p id={`${id}-problem`} className={fill.problem}>{problem.text}</p>}
    </div>
  );
}

/** "¿Está bien?": what the service would save, beside what was there before. */
function QuestionReview({ draft, record, flow, page }: {
  draft: HealthDraft; record: QuestionRecord | null; flow: QuestionFlow; page: QuestionPage;
}) {
  const { step } = flow;
  const { top, isSeen } = useReviewLook(draft.draftId);
  const lines = reviewLines(draft, page.facts.today?.date, record?.payload.answeredOn ?? null);
  return (
    <section ref={top} tabIndex={-1} lang="es" aria-label="¿Está bien?" className={`${styles.part} ${fill.review}`} data-testid="question-review">
      <h2 className={styles.heading}>¿Está bien?</h2>
      {record && <p className={`${day.card} ${styles.text}`}>{record.payload.text}</p>}
      <div className={`${day.card} ${styles.lines}`}>
        <h3 className={styles.title}>Vas a guardar</h3>
        <dl>
          {lines.map(({ what, value, before }) => (
            <div key={what}>
              <dt className={styles.title}>{what}</dt>
              <dd>
                <strong className={styles.text}>{value}</strong>
                {before && <span className={`${styles.title} ${styles.text}`}>antes: {before}</span>}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <FillFoot
        note={flow.message} page={page}
        side={step.at === 'REVIEW' || step.at === 'RENEWING' ? { label: 'Corregir', onTap: flow.correct } : undefined}
        main={{ label: yesLabel(step), isBusy: !canSayYes(step) || !isSeen, onTap: () => void flow.confirm() }}
      />
    </section>
  );
}
