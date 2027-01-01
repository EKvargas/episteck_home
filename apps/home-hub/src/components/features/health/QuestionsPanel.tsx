'use client';

import { CaretRight } from '@phosphor-icons/react';
import { RetryButton } from '../nutrition/RetryButton';
import { dated } from './health-format';
import { hasEntry, NEW_QUESTION, type Entry, type QuestionRecord, type QuestionsPart } from './question-model';
import { useStoryKeeper } from './StoryKeeper';
import type { QuestionPage } from './useQuestionFlow';
import fill from './Fill.module.css';
import day from './TodayPanel.module.css';
import styles from './QuestionsPanel.module.css';

/** The questions for the doctor: the ones without an answer first. Whoever may write opens one of them, or a new one. */
export function QuestionsPanel({ questions, page, onOpen }: { questions: QuestionsPart; page: QuestionPage; onOpen: (id: string) => void }) {
  const { entries, keep, saved, save } = useStoryKeeper();
  const mayWrite = page.mayWrite && save.unknownId === null;
  const isWritten = (id: string) => entries[id] !== undefined && hasEntry(entries[id]);
  const today = page.facts.today?.date;
  const opens = (record: QuestionRecord) => (
    <button type="button" className={`${styles.item} ${styles.opens}`} data-opens={record.key} onClick={() => onOpen(record.key)}>
      <Asked record={record} isWritten={isWritten(record.key)} />
      <CaretRight aria-hidden="true" weight="bold" className={fill.mark} />
    </button>
  );
  return (
    <div className={styles.part}>
      <div role="status">{saved?.list === 'READ' && <p className={day.saved}>Guardado</p>}</div>
      <Lost entries={entries} questions={questions} unknownId={save.unknownId} mayWrite={page.mayWrite} onDrop={(id) => keep(id, null)} />
      {questions.kind === 'UNREADABLE' ? (!saved || saved.list === 'READ') && (
        // After a save the keeper says it, with its own "Reintentar".
        <div className={`${day.card} ${day.message}`} role="alert">
          <p>No se pudieron leer las preguntas. Inténtalo de nuevo.</p>
          {/* An answer that waits for its question comes back with the list, so that one does not hold this. */}
          <RetryButton className={day.action} holds={isWritten(NEW_QUESTION)} />
        </div>
      ) : (
        <>
          {questions.open.length + questions.answered.length === 0 && <p className={day.card}>Todavía no hay preguntas.</p>}
          <Group title="Sin respuesta" records={questions.open}>
            {(record) => (mayWrite ? opens(record) : <div className={styles.item}><Asked record={record} isWritten={isWritten(record.key)} /></div>)}
          </Group>
          <Group title="Contestadas" records={questions.answered}>
            {/* An answer is corrected in the chat. What somebody wrote before it came is not lost for that. */}
            {(record) => (mayWrite && isWritten(record.key)
              ? <>{opens(record)}<Answer record={record} today={today} /></>
              : <div className={styles.item}><Asked record={record} isWritten={isWritten(record.key)} /><Answer record={record} today={today} /></div>)}
          </Group>
        </>
      )}
      {mayWrite && (
        <div className={day.foot}>
          <div className={fill.buttons}>
            <button type="button" className={fill.main} data-main-button data-opens={NEW_QUESTION} onClick={() => onOpen(NEW_QUESTION)}>
              {isWritten(NEW_QUESTION) ? 'Seguir con tu pregunta' : 'Anotar una pregunta'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Group({ title, records, children }: { title: string; records: QuestionRecord[]; children: (record: QuestionRecord) => React.ReactNode }) {
  if (records.length === 0) return null;
  return (
    <div className={`${day.card} ${styles.group}`}>
      <h2 className={styles.title}>{title}</h2>
      <ul aria-label={title}>{records.map((record) => <li key={record.key}>{children(record)}</li>)}</ul>
    </div>
  );
}

/** The question, and who asks it at the next visit. */
function Asked({ record: { payload }, isWritten = false }: { record: QuestionRecord; isWritten?: boolean }) {
  return (
    <span className={styles.asked}>
      <span className={styles.text}>{payload.text}</span>{' '}
      <span className={styles.who}>
        {payload.asks ?? (payload.answer === null && <span className={styles.nobody}>¿Quién pregunta?</span>)}
        {isWritten && <span className={styles.nobody}> sin guardar</span>}
      </span>
    </span>
  );
}

/** What the doctor said, whole and with its day. */
export function Answer({ record: { payload: { answer, answeredOn } }, today }: { record: QuestionRecord; today: string | undefined }) {
  if (answer === null) return null;
  return (
    <div className={styles.answer}>
      <span className={styles.title}>Lo que dijo el médico{answeredOn && `, ${dated(answeredOn, today)}`}</span>
      <p className={styles.text}>{answer}</p>
    </div>
  );
}

/**
 * What was written and has no form any more. Each is here, whole, until somebody has seen it and takes it away.
 * `unknownId`: the one that may be saved. The keeper of the page speaks of it.
 */
function Lost({ entries, questions, unknownId, mayWrite, onDrop }: {
  entries: Record<string, Entry>; questions: QuestionsPart; unknownId: string | null; mayWrite: boolean; onDrop: (id: string) => void;
}) {
  const records = questions.kind === 'READY' ? [...questions.open, ...questions.answered] : null;
  return Object.entries(entries).filter(([, entry]) => hasEntry(entry)).map(([id, { text, answer }]) => {
    const why = mayWrite && id === unknownId ? null : whyLost(id, records, mayWrite);
    const said = (id === NEW_QUESTION ? text : answer).trim();
    return why && (
      <div key={id} className={`${day.card} ${day.message}`} role="alert">
        <p>{why}{said ? `: ${said}` : '.'}</p>
        <button type="button" className={day.action} onClick={() => onDrop(id)}>Quitar</button>
      </div>
    );
  });
}

/** Why the form of what was written cannot be opened, or null when it can. `records` is null when the list could not be read. */
function whyLost(id: string, records: QuestionRecord[] | null, mayWrite: boolean): string | null {
  const record = records?.find(({ key }) => key === id);
  if (mayWrite && (record || id === NEW_QUESTION)) return null;
  if (id === NEW_QUESTION) return 'Ya no puedes guardar la pregunta que habías anotado';
  if (record) return `Ya no puedes guardar lo que habías anotado para «${record.payload.text}»`;
  return records ? 'Una pregunta ya no está en la lista, así que no se puede guardar lo que habías anotado para ella'
    : 'Habías anotado algo para una pregunta que ahora no se puede leer';
}
