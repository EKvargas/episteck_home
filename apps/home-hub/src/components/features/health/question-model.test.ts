import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseDraft, parseRecords } from '../../../integration/health/health-parsers.ts';
import { EnvelopeFactory } from '../../../integration/state/DataEnvelope.ts';
import {
  changedText, hasEntry, needsName, NEW_QUESTION, questionPayload, questionProblem, questionsPart, refusedQuestion, reviewLines, startEntry,
  type Entry, type QuestionRecord,
} from './question-model.ts';

const { care } = JSON.parse(
  readFileSync(new URL('../../../../test-support/health-fixture.json', import.meta.url), 'utf8'),
) as { care: { questions: unknown } };
const records = parseRecords('QUESTION', care.questions)!;
const [ANSWERED, OPEN] = records as QuestionRecord[];
const TODAY = '2027-01-15';
const NOW = new Date('2027-01-15T19:20:00Z');
const entry = (change: Partial<Entry> = {}, question: QuestionRecord | null = OPEN): Entry => ({ ...startEntry(question, 'Persona a'), ...change });

test('the ones without an answer first, each group from the oldest, and withdrawn ones nowhere', () => {
  const part = questionsPart(EnvelopeFactory.ready(records.toReversed(), 'LIVE'));
  assert.equal(part.kind, 'READY');
  if (part.kind !== 'READY') return;
  assert.deepEqual(part.open.map((one) => one.payload.text), ['¿Cuánta agua puede tomar al día?', '¿Hay que repetir el examen de potasio?']);
  assert.deepEqual(part.answered.map((one) => one.payload.text), ['¿Puede comer el Alimento b?']);
  assert.deepEqual(questionsPart(EnvelopeFactory.error('SERVICE_UNAVAILABLE', 'LIVE')), { kind: 'UNREADABLE' });
});

test('a new question has only its text, until somebody says "Yo pregunto"', () => {
  assert.equal(NEW_QUESTION, 'nueva');
  const typed = entry({ text: '  ¿Puede viajar? ' }, null);
  assert.equal(typed.version, 0);
  assert.deepEqual(questionPayload(typed, null), { text: '¿Puede viajar?', asks: null, answer: null, answered_on: null, withdrawn: false });
  assert.equal(questionPayload({ ...typed, isMine: true }, null).asks, 'Persona a');
});

test('the name is the one of who is looking, and it is asked for where there is none that fits', () => {
  assert.deepEqual(['Persona a', '', '   ', 'a'.repeat(40), 'a'.repeat(41)].map(needsName), [false, true, true, false, true]);
  assert.equal(startEntry(OPEN, 'a'.repeat(41)).name, '');
  assert.equal(questionPayload(entry({ isMine: true, name: ' Persona c ' }), OPEN).asks, 'Persona c');
  assert.equal(questionProblem(entry({ isMine: true, name: ' ' }), false, TODAY)?.field, 'name');
});

test('an answer keeps the rest of the question as it was saved', () => {
  const [, , TAKEN] = records as QuestionRecord[];
  const answered = entry({ answer: ' Sí, el lunes. ', on: '2027-01-14' }, TAKEN);
  assert.deepEqual(questionPayload(answered, TAKEN), {
    text: '¿Hay que repetir el examen de potasio?', asks: 'Luz', answer: 'Sí, el lunes.', answered_on: '2027-01-14', withdrawn: false,
  });
  // The day is asked for, and somebody who does not know it can leave it out.
  assert.equal(questionPayload({ ...answered, on: '' }, TAKEN).answered_on, null);
  // Only "Yo pregunto" on a question that Luz answered meanwhile: her answer stays.
  assert.deepEqual(questionPayload(entry({ isMine: true }, ANSWERED), ANSWERED), {
    text: '¿Puede comer el Alimento b?', asks: 'Persona a', answer: 'Sí, una porción pequeña.', answered_on: '2027-01-12', withdrawn: false,
  });
});

test('what was entered: a text, a name to put or an answer; spaces are nothing', () => {
  assert.equal(hasEntry(entry()), false);
  assert.equal(hasEntry(entry({}, null)), false);
  assert.equal(hasEntry(entry({ text: '  ' }, null)), false);
  assert.equal(hasEntry(entry({ text: 'x' }, null)), true);
  for (const change of [{ isMine: true }, { answer: 'x' }, { on: '2027-01-14' }]) assert.equal(hasEntry(entry(change)), true, JSON.stringify(change));
});

test('what has to be corrected before the review, by field', () => {
  const problem = (change: Partial<Entry>, isNew = false) => questionProblem(entry(change, isNew ? null : OPEN), isNew, TODAY);
  assert.deepEqual(problem({ isMine: true }, true), { field: 'text', text: 'Escribe la pregunta.' });
  assert.equal(problem({ text: '¿Puede viajar?' }, true), null);
  assert.deepEqual(problem({ on: '2027-01-14' }), { field: 'answer', text: 'Escribe lo que dijo el médico, o borra el día.' });
  assert.deepEqual(problem({ answer: 'Sí', on: '2027-01-16' }), { field: 'on', text: 'Ese día todavía no ha llegado.' });
  assert.equal(problem({ answer: 'Sí', on: '2027-01-15' }), null);
  assert.equal(problem({ answer: 'Sí' }), null);
});

test('a text longer than the service takes says by how much, and nothing is cut in silence', () => {
  const problem = (change: Partial<Entry>, isNew = false) => questionProblem(entry(change, isNew ? null : OPEN), isNew, TODAY);
  assert.equal(problem({ text: ` ${'ñ'.repeat(300)} ` }, true), null);
  assert.deepEqual(problem({ text: '😀'.repeat(301) }, true), { field: 'text', text: 'Es muy largo: quita 1 letra.' });
  assert.deepEqual(problem({ isMine: true, name: 'a'.repeat(42) }), { field: 'name', text: 'Es muy largo: quita 2 letras.' });
  assert.equal(problem({ answer: 'a'.repeat(1000) }), null);
  assert.deepEqual(problem({ answer: 'a'.repeat(1010) }), { field: 'answer', text: 'Es muy largo: quita 10 letras.' });
});

test('the review says what will be saved, what was there before, and a day that is missing', () => {
  const lines = (changes: { field: string; before: unknown; after: unknown }[]) => (
    reviewLines(parseDraft('QUESTION', { draft_id: 'a'.repeat(32), key: 'x', changes, alerts: [] })!, TODAY)
  );
  assert.deepEqual(lines([{ field: 'text', before: null, after: '¿Puede viajar?' }]), [{ what: 'Pregunta', value: '¿Puede viajar?', before: null }]);
  assert.deepEqual(lines([{ field: 'asks', before: 'Luz', after: 'Persona a' }]), [{ what: 'Quién pregunta', value: 'Persona a', before: 'Luz' }]);
  assert.deepEqual(lines([{ field: 'answer', before: null, after: 'Sí' }, { field: 'answered_on', before: null, after: '2027-01-14' }]), [
    { what: 'Lo que dijo el médico', value: 'Sí', before: null }, { what: 'Día', value: '14 ene', before: null },
  ]);
  assert.deepEqual(lines([{ field: 'answer', before: null, after: 'Sí' }]), [
    { what: 'Lo que dijo el médico', value: 'Sí', before: null }, { what: 'Día', value: 'sin anotar', before: null },
  ]);
  assert.deepEqual(lines([{ field: 'answered_on', before: '2027-01-12', after: null }]), [{ what: 'Día', value: 'sin anotar', before: '12 ene' }]);
  // The answer of somebody else on the same day: the day did not change, so it is not said to be missing.
  assert.deepEqual(reviewLines(
    { draftId: 'x', key: 'x', alerts: [], totals: null, changes: [{ field: 'answer', before: 'No', after: 'Sí' }] }, TODAY, '2027-01-12',
  ), [{ what: 'Lo que dijo el médico', value: 'Sí', before: 'No' }]);
});

test('somebody was faster: who, and how long ago', () => {
  const luz = { ...OPEN, savedAt: '2027-01-15T19:17:30Z' };
  assert.equal(changedText(luz, 'PSN-00001', NOW, 'America/Bogota'), 'Luz cambió esta pregunta hace 2 minutos. No se guardó nada tuyo todavía.');
  assert.equal(changedText(luz, 'PSN-00002', NOW, 'America/Bogota'), 'Cambiaste esta pregunta en otro sitio hace 2 minutos. No se guardó nada de esta pantalla todavía.');
  assert.equal(changedText({ ...luz, savedByName: null }, 'PSN-00001', NOW, 'America/Bogota'), 'Otra persona de la familia cambió esta pregunta hace 2 minutos. No se guardó nada tuyo todavía.');
});

test('a field the service refused, where the form has it, and never its code', () => {
  assert.deepEqual(refusedQuestion({ error: 'INVALID_FIELD', field: 'text', reason: 'TOO_LONG' }), { field: 'text', text: 'Este dato no se aceptó: el texto es muy largo.' });
  assert.equal(refusedQuestion({ error: 'INVALID_FIELD', field: 'asks', reason: 'TOO_LONG' }).field, 'name');
  assert.deepEqual(refusedQuestion({ error: 'INVALID_FIELD', field: 'answered_on', reason: 'IN_FUTURE' }), { field: 'on', text: 'Ese día todavía no ha llegado.' });
  assert.deepEqual(refusedQuestion({ error: 'INVALID_FIELD', field: 'key', reason: 'UNKNOWN_KEY' }), { field: null, text: 'Esta pregunta ya no está en la lista. Lo que anotaste sigue aquí.' });
  for (const field of ['answer', 'withdrawn', 'settings.timezone', undefined]) {
    assert.doesNotMatch(refusedQuestion({ error: 'INVALID_FIELD', field, reason: 'SOMETHING_NEW' }).text, /SOMETHING|_/);
  }
});
