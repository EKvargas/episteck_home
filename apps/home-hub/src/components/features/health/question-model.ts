import type { ChangeValue, HealthDraft, HealthRecord } from '../../../integration/health/health-contract.ts';
import type { WriteError } from '../../../integration/health/write-guard.ts';
import type { DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { agoWords } from './fill-messages.ts';
import { capitalized, dated, savedBy, tooLong } from './health-format.ts';

// The questions for the doctor: their list, what somebody enters for one of them, and what the service gets. Pure.

export type QuestionRecord = Pick<HealthRecord<'QUESTION'>, 'key' | 'version' | 'savedBy' | 'savedByName' | 'savedAt' | 'payload'>;
/** Each group from the oldest question to the newest. */
export type QuestionsPart = { kind: 'READY'; open: QuestionRecord[]; answered: QuestionRecord[] } | { kind: 'UNREADABLE' };

export function questionsPart(questions: DataEnvelope<HealthRecord<'QUESTION'>[]>): QuestionsPart {
  if (questions.delivery !== 'READY' || !questions.data) return { kind: 'UNREADABLE' };
  const shown = questions.data
    .filter((one) => !one.payload.withdrawn)
    .sort((a, b) => Date.parse(a.askedAt ?? a.savedAt) - Date.parse(b.askedAt ?? b.savedAt))
    // Only this goes to the phone.
    .map(({ key, version, savedBy: by, savedByName, savedAt, payload }): QuestionRecord => ({ key, version, savedBy: by, savedByName, savedAt, payload }));
  return {
    kind: 'READY', open: shown.filter((one) => one.payload.answer === null), answered: shown.filter((one) => one.payload.answer !== null),
  };
}

// --- what somebody enters ---

/** In the place of a key, for the question that has none yet. */
export const NEW_QUESTION = 'nueva';
/** As long as the service takes them. */
const LONGEST = { text: 300, name: 40, answer: 1000 } as const;

/** What is entered for one question. `version` is the one that was on the screen when that began. */
export type Entry = {
  version: number;
  /** Of a new question. */
  text: string;
  /** "Yo pregunto". */
  isMine: boolean;
  /** Who that is. */
  name: string;
  answer: string;
  /** The day of the answer, or ''. */
  on: string;
};
export type EntryField = 'text' | 'name' | 'answer' | 'on';
export type EntryProblem = { field: EntryField | null; text: string };

/** The Hub has no name to put, or one that the service does not take. */
export const needsName = (viewerName: string): boolean => viewerName.trim() === '' || tooLong(viewerName, LONGEST.name) !== null;

/** `question` is null for a new one. */
export const startEntry = (question: QuestionRecord | null, viewerName: string): Entry => ({
  version: question?.version ?? 0, text: '', isMine: false, name: needsName(viewerName) ? '' : viewerName.trim(), answer: '', on: '',
});

export const hasEntry = ({ text, isMine, answer, on }: Entry): boolean => (
  text.trim() !== '' || isMine || answer.trim() !== '' || on !== ''
);

function lengthProblem(entry: Entry): EntryProblem | null {
  for (const field of ['text', 'name', 'answer'] as const) {
    const text = field === 'name' && !entry.isMine ? null : tooLong(entry[field], LONGEST[field]);
    if (text !== null) return { field, text };
  }
  return null;
}

/** The first thing to correct before the review. `today` is where the person lives. */
export function questionProblem(entry: Entry, isNew: boolean, today: string | undefined): EntryProblem | null {
  const { text, isMine, name, answer, on } = entry;
  if (isNew && text.trim() === '') return { field: 'text', text: 'Escribe la pregunta.' };
  if (isMine && name.trim() === '') return { field: 'name', text: 'Escribe tu nombre.' };
  if (on !== '' && answer.trim() === '') return { field: 'answer', text: 'Escribe lo que dijo el médico, o borra el día.' };
  if (on !== '' && today !== undefined && on > today) return { field: 'on', text: 'Ese día todavía no ha llegado.' };
  return lengthProblem(entry);
}

/** The whole question as the service takes it: what was entered, and the rest as it was saved. */
export function questionPayload({ text, isMine, name, answer, on }: Entry, question: QuestionRecord | null) {
  const saved = question?.payload;
  const said = answer.trim();
  return {
    text: saved?.text ?? text.trim(),
    asks: isMine ? name.trim() : saved?.asks ?? null,
    answer: said || (saved?.answer ?? null),
    answered_on: said ? on || null : saved?.answeredOn ?? null,
    withdrawn: false,
  };
}

// --- the review and what can go wrong ---

export type QuestionLine = { what: string; value: string; before: string | null };

/** `savedOn` is the day that the question already has for its answer. */
export function reviewLines({ changes }: HealthDraft, today: string | undefined, savedOn: string | null = null): QuestionLine[] {
  const changed = (field: string) => changes.find((change) => change.field === field);
  const words = (value: ChangeValue): string | null => (typeof value === 'string' && value !== '' ? value : null);
  const day = (value: ChangeValue): string | null => (typeof value === 'string' ? dated(value, today) : null);
  const line = (what: string, field: string, read = words, missing = ''): QuestionLine[] => {
    const change = changed(field);
    return change ? [{ what, value: read(change.after) ?? missing, before: read(change.before) }] : [];
  };
  const isDayMissing = changed('answer') !== undefined && !changed('answered_on') && savedOn === null;
  return [
    ...line('Pregunta', 'text'), ...line('Quién pregunta', 'asks'), ...line('Lo que dijo el médico', 'answer'),
    ...line('Día', 'answered_on', day, 'sin anotar'), ...(isDayMissing ? [{ what: 'Día', value: 'sin anotar', before: null }] : []),
  ];
}

/** Somebody saved this question after it was opened. `question` is as it is now. */
export function changedText(question: QuestionRecord, viewerId: string, now: Date, timeZone: string): string {
  const when = agoWords(question.savedAt, now, timeZone);
  const who = savedBy(question, viewerId);
  return who === 'tú'
    ? `Cambiaste esta pregunta en otro sitio ${when}. No se guardó nada de esta pantalla todavía.`
    : `${capitalized(who)} cambió esta pregunta ${when}. No se guardó nada tuyo todavía.`;
}

const FIELDS: Record<string, EntryField> = { text: 'text', asks: 'name', answer: 'answer', answered_on: 'on' };

/** `field` is null when the form has no place for it. */
export function refusedQuestion({ field = '', reason }: WriteError): EntryProblem {
  const own = FIELDS[field] ?? null;
  if (field === 'key') return { field: null, text: 'Esta pregunta ya no está en la lista. Lo que anotaste sigue aquí.' };
  if (own === null) return { field: null, text: 'Un dato de la pregunta no se aceptó. Avisa a quien administra Olin en casa.' };
  if (reason === 'IN_FUTURE') return { field: own, text: 'Ese día todavía no ha llegado.' };
  return { field: own, text: reason === 'TOO_LONG' ? 'Este dato no se aceptó: el texto es muy largo.' : 'Este dato no se aceptó. Revísalo y vuelve a intentarlo.' };
}
