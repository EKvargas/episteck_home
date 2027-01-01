import { randomUUID } from 'node:crypto';
import { calendarDate, InvalidField } from './fake-health-day.mjs';

/**
 * The questions for the doctor as svc-health takes and keeps them (services/health/app/domain/story.py), for the
 * two steps of fake-health-writes.mjs. `questions` of the memory holds what one run of a test saved, by person and key.
 */

const NAMES = ['text', 'asks', 'answer', 'answered_on', 'withdrawn'];

function words(value, field, most) {
  if ((value ?? null) === null) return null;
  if (typeof value !== 'string') throw new InvalidField(field, 'INVALID_TYPE');
  if ([...value.trim()].length > most) throw new InvalidField(field, 'TOO_LONG');
  return value.trim() || null;
}

/** A question as the service keeps it, or the first field it refuses. */
function readQuestion(given, today) {
  const unknown = Object.keys(given).find((name) => !NAMES.includes(name));
  if (unknown) throw new InvalidField(unknown, 'UNKNOWN_FIELD');
  const text = words(given.text, 'text', 300);
  if (text === null) throw new InvalidField('text', 'REQUIRED');
  const question = {
    text, asks: words(given.asks, 'asks', 40), answer: words(given.answer, 'answer', 1000),
    answered_on: (given.answered_on ?? null) === null ? null : calendarDate(given.answered_on, 'answered_on'),
    withdrawn: given.withdrawn ?? false,
  };
  if (question.answered_on !== null && question.answer === null) throw new InvalidField('answer', 'REQUIRED');
  if (question.answered_on !== null && question.answered_on > today) throw new InvalidField('answered_on', 'IN_FUTURE');
  return question;
}

const recordsOf = (person) => person.questions?.records ?? [];
const memoryKey = (personId, key) => `${personId}/${key}`;

/** The version that a save has to be based on: 0 for a question that is not there yet. */
export const versionOf = (person, key) => recordsOf(person).find((one) => one.key === key)?.version ?? 0;

/**
 * What a proposal says: its key, its payload and the payload before it, or null when it is not about the version that
 * is saved. The key comes first, then the version, then the words, as in the service.
 */
export function proposedQuestion(person, key, base, given) {
  const saved = recordsOf(person).find((one) => one.key === key);
  if (key !== null && !saved) throw new InvalidField('key', 'UNKNOWN_KEY');
  if (base !== versionOf(person, key)) return null;
  return { key: key ?? randomUUID(), before: saved?.payload ?? null, payload: readQuestion(given, person.day.date) };
}

/** `by`: who saved it, and when. */
export function keepQuestion(person, personId, { key, payload }, memory, by) {
  const saved = recordsOf(person).find((one) => one.key === key);
  memory.questions.set(memoryKey(personId, key), {
    key, version: (saved?.version ?? 0) + 1, plan_version: null, ...by, source: 'APP_FORM', asked_at: saved?.asked_at ?? by.saved_at, payload,
  });
}

/** Luz says that she will ask this question. False for one that nobody has saved: nobody can be faster with that. */
export function takeAsLuz(person, personId, key, memory, savedAt) {
  const saved = recordsOf(person).find((one) => one.key === key);
  if (!saved) return false;
  keepQuestion(person, personId, { key, payload: { ...saved.payload, asks: 'Luz' } }, memory, {
    saved_by: 'PSN-00002', saved_by_name: 'Luz', saved_at: savedAt,
  });
  return true;
}

/** The records of a person with the questions this run saved: a new version in its place, a new question at the end. */
export function withQuestions(person, personId, { questions: saved }) {
  const mine = new Map([...saved].filter(([id]) => id.startsWith(`${personId}/`)).map(([, record]) => [record.key, record]));
  if (mine.size === 0) return person;
  const kept = recordsOf(person).map((one) => mine.get(one.key) ?? one);
  const added = [...mine.values()].filter((one) => !kept.includes(one));
  return { ...person, questions: { records: [...kept, ...added] } };
}
