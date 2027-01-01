import Link from 'next/link';
import { RetryButton } from '../nutrition/RetryButton';
import { saludPath } from './health-format';
import { InnerTabs } from './InnerTabs';
import { NoteText } from './NoteText';
import type { NotesPart, VisitsPart, VisitView } from './visits-model';
import segments from './segments.module.css';
import day from './TodayPanel.module.css';
import styles from './VisitsPanel.module.css';

const PATH = '/health/citas';
/** `all`: the address asked for every past appointment and note. */
type Common = { all: boolean; person: string | null };

/** Citas: the appointments, and in the second inner tab the notes of the visits. */
export function VisitsPanel({ visits, notes, ...common }: Common & { visits: VisitsPart; notes: NotesPart }) {
  return (
    <section lang="es" aria-label="Citas" className={day.day} data-testid="salud-visits">
      <InnerTabs
        name="parte" label="Citas y notas" className={segments.segments} value="citas"
        tabs={[
          { id: 'citas', label: 'Citas', panel: <Visits part={visits} {...common} /> },
          { id: 'notas', label: 'Notas', panel: <Notes part={notes} {...common} /> },
        ]}
      />
    </section>
  );
}

function Visits({ part, all, person }: Common & { part: VisitsPart }) {
  if (part.kind === 'EMPTY') return <p className={day.card}>Todavía no hay citas.</p>;
  return (
    <div className={styles.part}>
      {(part.next || (part.kind === 'READY' && part.isNoneAhead)) && (
        <div className={day.card}>
          <h2 className={styles.title}>Próxima cita</h2>
          {part.next ? <Visit visit={part.next} isNext /> : <p className={styles.where}>No hay una próxima cita anotada.</p>}
        </div>
      )}
      {part.kind === 'UNREADABLE' ? <Unreadable text={`No se pudieron leer las ${part.next ? 'demás citas' : 'citas'}.`} /> : (
        <>
          <VisitList title={part.laterTitle} visits={part.later} />
          <VisitList title="Anteriores" visits={part.past} />
          <MoreLink all={all} hidden={part.hidden} count={part.past.length} open={{}} person={person} />
        </>
      )}
    </div>
  );
}

function VisitList({ title, visits }: { title: string; visits: VisitView[] }) {
  if (visits.length === 0) return null;
  return (
    <div className={day.card}>
      <h2 className={styles.title}>{title}</h2>
      <ul className={styles.list} aria-label={title}>
        {visits.map((visit) => <li key={visit.key}><Visit visit={visit} /></li>)}
      </ul>
    </div>
  );
}

function Visit({ visit: { when, where, questions }, isNext = false }: { visit: VisitView; isNext?: boolean }) {
  return (
    <div className={styles.visit} data-next={isNext || undefined}>
      <strong className={styles.when}>{when}</strong>{' '}
      {where && <span className={styles.where}>{where}</span>}
      {questions && (
        <div className={`${styles.questions} ${styles.text}`}>
          <span className={styles.small}>Preguntas para el médico:</span> {questions}
        </div>
      )}
    </div>
  );
}

function Notes({ part, all, person }: Common & { part: NotesPart }) {
  if (part.kind === 'EMPTY') return <p className={day.card}>Todavía no hay notas.</p>;
  if (part.kind === 'UNREADABLE') return <Unreadable text="No se pudieron leer las notas." />;
  return (
    <div className={styles.part}>
      <ul className={`${day.card} ${styles.list}`} aria-label="Notas">
        {part.notes.map((note) => (
          <li key={note.key}>
            <strong className={styles.when}>{note.when}</strong>{' '}
            {note.doctor && <span className={styles.where}>{note.doctor}</span>}
            {note.short ? <NoteText text={note.text} short={note.short} /> : <p className={styles.text}>{note.text}</p>}
          </li>
        ))}
      </ul>
      <MoreLink all={all} hidden={part.hidden} count={part.notes.length} open={{ parte: 'notas' }} person={person} />
    </div>
  );
}

function Unreadable({ text }: { text: string }) {
  return (
    <div className={`${day.card} ${day.message}`} role="alert">
      <p>{text} Inténtalo de nuevo.</p>
      <RetryButton className={day.action} />
    </div>
  );
}

function MoreLink({ all, hidden, count, open, person }: Common & { hidden: number; count: number; open: Record<string, string> }) {
  const to = (more: Record<string, string>) => saludPath(PATH, person, { ...open, ...more });
  const link = `${day.action} ${styles.more}`;
  if (hidden > 0) return <Link className={link} href={to({ todos: '1' })} prefetch={false}>Ver todas ({count + hidden})</Link>;
  return all ? <Link className={link} href={to({})} prefetch={false}>Ver solo las últimas</Link> : null;
}
