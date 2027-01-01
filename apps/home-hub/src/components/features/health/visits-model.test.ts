import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Appointment, DoctorNote, HealthRecord, HealthSummary } from '../../../integration/health/health-contract.ts';
import { parseRecords, parseSummary } from '../../../integration/health/health-parsers.ts';
import { EnvelopeFactory } from '../../../integration/state/DataEnvelope.ts';
import { notesPart, visitsOutcome, visitsPart } from './visits-model.ts';

const { care } = JSON.parse(
  readFileSync(new URL('../../../../test-support/health-fixture.json', import.meta.url), 'utf8'),
) as Record<'care', { summary: unknown; appointments: unknown; notes: unknown }>;
const summary = parseSummary(care.summary)!;
const appointments = parseRecords('APPOINTMENT', care.appointments)!;
const notes = parseRecords('NOTE', care.notes)!;
/** 14:20 of 15 January 2027 in Bogota. */
const NOW = new Date('2027-01-15T19:20:00Z');

type Visit = HealthRecord<'APPOINTMENT'>;
const visit = (on: string, change: Partial<Appointment> = {}): Visit => ({
  ...appointments[0], key: `${on} ${change.time ?? ''}`,
  payload: { on, time: null, doctor: null, place: null, questions: null, withdrawn: false, ...change },
});
const note = (on: string, change: Partial<DoctorNote> = {}): HealthRecord<'NOTE'> => (
  { ...notes[0], key: on, payload: { on, doctor: null, text: `Nota del ${on}.`, withdrawn: false, ...change } }
);
const withNext = (next: Visit | null, change: Partial<HealthSummary> = {}): HealthSummary => (
  { ...summary, nextAppointment: next, ...change }
);
const visitsOf = (records: Visit[], of = summary, all = false, now = NOW) => {
  const part = visitsPart(of, EnvelopeFactory.ready(records, 'LIVE'), { now, all });
  assert.equal(part.kind, 'READY');
  return part.kind === 'READY' ? part : assert.fail();
};
const when = (views: { when: string }[]) => views.map((view) => view.when);

test('the next appointment is first with its questions, and the past ones come after it', () => {
  const part = visitsOf(appointments);
  assert.deepEqual(part.next, {
    key: appointments[1].key, when: 'Mié 20 ene, 9:00', where: 'Dr X · Consultorio 1', questions: '¿Qué hago si olvido una pastilla?',
  });
  assert.deepEqual(part.later, []);
  assert.deepEqual(when(part.past), ['Jue 10 dic 2026, 10:00']);
});

test('later ones go by date, past ones from the newest, and withdrawn ones are never there', () => {
  const next = visit('2027-01-16', { time: '08:00' });
  const part = visitsOf([
    visit('2027-02-10'), visit('2027-01-16', { time: '15:30' }), next, visit('2027-01-02'), visit('2026-12-30'),
    visit('2027-01-20', { withdrawn: true }), visit('2027-01-01', { withdrawn: true }),
  ], withNext(next));
  assert.equal(part.next?.when, 'Sáb 16 ene, 8:00');
  assert.deepEqual(when(part.later), ['Sáb 16 ene, 3:30 p. m.', 'Mié 10 feb']);
  assert.deepEqual(when(part.past), ['Sáb 2 ene', 'Mié 30 dic 2026']);
});

test('one of today whose time has passed is a past one, on the clock of the person', () => {
  const morning = visit('2027-01-15', { time: '09:00' });
  const open = visit('2027-01-15');
  const evening = visit('2027-01-15', { time: '18:00' });
  const part = visitsOf([morning, open, evening], withNext(open));
  assert.deepEqual([part.next?.when, when(part.later), when(part.past)], [
    'Vie 15 ene', ['Vie 15 ene, 6 p. m.'], ['Vie 15 ene, 9:00'],
  ]);
  // 23:30 of the 15th in Bogota is already the 16th in UTC.
  const late = visitsOf([evening], withNext(null), false, new Date('2027-01-16T04:30:00Z'));
  assert.deepEqual([late.next, when(late.past)], [null, ['Vie 15 ene, 6 p. m.']]);
});

test('the service decides which one is next, also when the list was read a moment before or after', () => {
  const next = visit('2027-01-18');
  assert.deepEqual(visitsOf([], withNext(next)).next?.when, 'Lun 18 ene');
  const other = visit('2027-01-17');
  const part = visitsOf([other, next], withNext(next));
  assert.deepEqual([part.next?.when, when(part.later)], ['Lun 18 ene', ['Dom 17 ene']]);
});

test('without a time zone the date in UTC says what is past, and each date has its year', () => {
  const part = visitsOf([visit('2027-01-14'), visit('2027-01-15', { time: '09:00' }), visit('2027-01-20')], withNext(null, { settings: null, today: null }));
  assert.deepEqual([when(part.later), when(part.past)], [['Vie 15 ene 2027, 9:00', 'Mié 20 ene 2027'], ['Jue 14 ene 2027']]);
  // Without settings the service never says which one is next, but these are ahead.
  assert.deepEqual([part.next, part.isNoneAhead, part.laterTitle], [null, false, 'Próximas citas']);
});

test('"there is no next appointment" is said only when none is ahead', () => {
  const ahead = (records: Visit[], next: Visit | null) => {
    const { isNoneAhead, laterTitle } = visitsOf(records, withNext(next));
    return [isNoneAhead, laterTitle];
  };
  assert.equal(ahead([visit('2027-01-14')], null)[0], true);
  // One saved after the summary was read.
  assert.deepEqual(ahead([visit('2027-01-14'), visit('2027-01-20')], null), [false, 'Próximas citas']);
  assert.deepEqual(ahead([visit('2027-01-20')], visit('2027-01-18')), [false, 'Después']);
  assert.equal(ahead([], visit('2027-01-18'))[0], false);
});

test('the last three past ones show, and the rest on request', () => {
  const records = ['2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06'].map((on) => visit(on));
  const short = visitsOf(records, withNext(null));
  assert.deepEqual([when(short.past), short.hidden], [['Mié 6 ene', 'Mar 5 ene', 'Lun 4 ene'], 2]);
  const all = visitsOf(records, withNext(null), true);
  assert.deepEqual([all.past.length, all.hidden], [5, 0]);
});

test('appointments that could not be read never look like none, and the next one still shows', () => {
  const failed = EnvelopeFactory.error<Visit[]>('SERVICE_UNAVAILABLE', 'LIVE');
  const part = visitsPart(summary, failed, { now: NOW, all: false });
  assert.deepEqual([part.kind, part.kind === 'UNREADABLE' && part.next?.when], ['UNREADABLE', 'Mié 20 ene, 9:00']);
  assert.equal(visitsPart(withNext(null), EnvelopeFactory.ready([], 'LIVE'), { now: NOW, all: false }).kind, 'EMPTY');
  assert.equal(visitsPart(withNext(null), EnvelopeFactory.ready([visit('2027-01-20', { withdrawn: true })], 'LIVE'), { now: NOW, all: false }).kind, 'EMPTY');
});

const notesOf = (records: HealthRecord<'NOTE'>[], all = false) => {
  const part = notesPart(summary, EnvelopeFactory.ready(records, 'LIVE'), { all });
  return part.kind === 'READY' ? part : assert.fail(part.kind);
};

test('notes go from the newest, each with its date, doctor and text; withdrawn ones never', () => {
  const part = notesOf([...notes, note('2027-01-10', { withdrawn: true })]);
  assert.deepEqual(part.notes.map(({ when: date, doctor, text, short }) => [date, doctor, text, short]), [
    ['Lun 4 ene', null, 'Otra nota de ejemplo.', null], ['Jue 10 dic 2026', 'Dr X', 'Nota de ejemplo.', null],
  ]);
});

test('a long note also has a short version, and keeps all its words', () => {
  const text = 'Una frase que se repite. '.repeat(20).trim();
  const [long] = notesOf([note('2027-01-04', { text })]).notes;
  assert.equal(long.text, text);
  assert.ok(long.short!.length < 160 && long.short!.endsWith('…'));
});

test('the last four notes show, and the rest on request; no notes and unread notes are not the same', () => {
  const many = ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06'].map((on) => note(on));
  assert.deepEqual([notesOf(many).notes.length, notesOf(many).hidden, notesOf(many, true).notes.length], [4, 2, 6]);
  assert.equal(notesPart(summary, EnvelopeFactory.ready([], 'LIVE'), { all: false }).kind, 'EMPTY');
  assert.equal(notesPart(summary, EnvelopeFactory.error('SERVICE_UNAVAILABLE', 'LIVE'), { all: false }).kind, 'UNREADABLE');
});

test('the log word says which part could not be read', () => {
  assert.equal(visitsOutcome('READY', 'EMPTY'), 'VISITS');
  assert.equal(visitsOutcome('EMPTY', 'EMPTY'), 'EMPTY');
  assert.equal(visitsOutcome('UNREADABLE', 'READY'), 'WITHOUT_APPOINTMENTS');
  assert.equal(visitsOutcome('EMPTY', 'UNREADABLE'), 'WITHOUT_NOTES');
  assert.equal(visitsOutcome('UNREADABLE', 'UNREADABLE'), 'UNREADABLE');
});
