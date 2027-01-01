import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseConfirmation, parseDraft, parseRecords } from '../src/integration/health/health-parsers.ts';
import { answer, answerWrite } from './fake-health.mjs';
import { newMemory } from './fake-health-writes.mjs';

const FIXTURE = JSON.parse(readFileSync(new URL('./health-fixture.json', import.meta.url), 'utf8'));
// The day of the fixture, so its dates are the ones of the service.
const NOW = new Date('2027-01-15T17:30:00Z');
const PERSON = 'PSN-00001';
const [ANSWERED, OPEN] = FIXTURE.care.questions.records;
const NEW = { text: '¿Puede tomar la Pastilla a con comida?', asks: null, answer: null, answered_on: null, withdrawn: false };

/** One test of a browser: a scenario and its own memory. */
function run(scenario) {
  const memory = newMemory();
  const post = (path, body, as) => answerWrite(as, `/people/${PERSON}/${path}`, body, NOW, memory);
  return {
    questions: () => answer(scenario, `/people/${PERSON}/records/QUESTION`, new URLSearchParams(), NOW, memory).body.records,
    propose: (change = {}, as = scenario) => post('drafts', { kind: 'QUESTION', key: null, base_version: 0, payload: NEW, ...change }, as),
    confirm: (draftId, kind = 'QUESTION', as = scenario) => post(`drafts/${draftId}/confirm`, { kind }, as),
  };
}
const invalid = (field, reason) => ({ status: 422, body: { detail: 'INVALID_FIELD', field, reason } });

test('a new question gets a key of its own, and is read back with who saved it and when it was asked', () => {
  const { questions, propose, confirm } = run('care');
  const { status, body } = propose({ payload: { text: `  ${NEW.text} ` } });
  assert.equal(status, 200);
  assert.match(body.key, /^[0-9a-f]{8}-[0-9a-f]{4}-4/);
  assert.deepEqual(body.payload, NEW);
  assert.deepEqual(body.changes, [{ field: 'text', before: null, after: NEW.text }]);
  // As in the service: a question adds nothing up.
  assert.equal('totals' in body, false);
  assert.ok(parseDraft('QUESTION', body));
  assert.equal(questions().length, 4, 'nothing is saved before the yes');

  const saved = confirm(body.draft_id);
  assert.deepEqual(saved, { status: 200, body: { key: body.key, version: 1 } });
  assert.ok(parseConfirmation(saved.body));
  const records = questions();
  assert.ok(parseRecords('QUESTION', { records }));
  const { key, version, saved_by, saved_by_name, asked_at, saved_at, payload } = records.at(-1);
  assert.deepEqual([key, version, saved_by, asked_at === saved_at, payload], [body.key, 1, PERSON, true, NEW]);
  assert.equal(saved_by_name, FIXTURE.care.summary.settings.payload.people.find((one) => one.person_id === PERSON)?.name ?? null);
  // The same yes again saves nothing more.
  assert.deepEqual(confirm(body.draft_id), saved);
  assert.equal(questions().length, 5);
});

test('an answer is another version of the same question, which keeps when it was asked and its place', () => {
  const { questions, propose, confirm } = run('care');
  const askedAt = questions()[1].asked_at;
  const payload = { ...OPEN.payload, answer: 'Lo que diga el examen.', answered_on: '2027-01-15' };
  const { body } = propose({ key: OPEN.key, base_version: 1, payload });
  assert.deepEqual(body.changes, [
    { field: 'answer', before: null, after: 'Lo que diga el examen.' }, { field: 'answered_on', before: null, after: '2027-01-15' },
  ]);
  assert.deepEqual(confirm(body.draft_id).body, { key: OPEN.key, version: 2 });
  const record = questions()[1];
  assert.deepEqual([record.key, record.version, record.asked_at, record.payload], [OPEN.key, 2, askedAt, payload]);
});

test('what the service refuses in a question', () => {
  const { propose, confirm } = run('care');
  for (const [change, field, reason] of [
    [{ text: ' ' }, 'text', 'REQUIRED'], [{ text: 'a'.repeat(301) }, 'text', 'TOO_LONG'], [{ asks: 'a'.repeat(41) }, 'asks', 'TOO_LONG'],
    [{ answer: 'a'.repeat(1001) }, 'answer', 'TOO_LONG'], [{ answered_on: '2027-01-15' }, 'answer', 'REQUIRED'],
    [{ answer: 'Sí', answered_on: '2027-01-16' }, 'answered_on', 'IN_FUTURE'], [{ answer: 'Sí', answered_on: 'ayer' }, 'answered_on', 'INVALID_DATE'],
    [{ who: 'x' }, 'who', 'UNKNOWN_FIELD'],
  ]) {
    assert.deepEqual(propose({ payload: { ...NEW, ...change } }), invalid(field, reason), JSON.stringify(change));
  }
  assert.deepEqual(propose({ key: '00000000-0000-4000-8000-0000000000ff' }), invalid('key', 'UNKNOWN_KEY'));
  const conflict = { status: 409, body: { detail: 'VERSION_CONFLICT' } };
  assert.deepEqual(propose({ base_version: 1 }), conflict);
  assert.deepEqual(propose({ key: ANSWERED.key, base_version: 1, payload: ANSWERED.payload }), conflict);
  // The version comes before the words, as in the service.
  assert.deepEqual(propose({ key: ANSWERED.key, base_version: 1, payload: { ...NEW, text: ' ' } }), conflict);
  // A draft of a question is no draft of a day.
  assert.equal(confirm(propose().body.draft_id, 'DAY').status, 404);
});

test('a race: Luz takes the question first, once, and then it can be saved again', () => {
  for (const step of ['draft', 'confirm']) {
    const { questions, propose, confirm } = run(`${step}-raced`);
    const mine = (base_version) => propose({ key: OPEN.key, base_version, payload: { ...OPEN.payload, asks: 'Yo' } });
    const first = mine(1);
    const refused = step === 'draft' ? first : confirm(first.body.draft_id);
    assert.deepEqual(refused, { status: 409, body: { detail: 'VERSION_CONFLICT' } });
    const { version, saved_by_name, saved_at, payload } = questions()[1];
    assert.deepEqual([version, saved_by_name, payload.asks], [2, 'Luz', 'Luz']);
    assert.equal(NOW - Date.parse(saved_at), 150_000);
    assert.deepEqual(confirm(mine(2).body.draft_id).body, { key: OPEN.key, version: 3 });
  }
  // Nobody can be faster with a question that is new.
  const { propose, confirm } = run('confirm-raced');
  assert.equal(confirm(propose().body.draft_id).status, 200);
});

test('a lost answer and a refusal work for a question as they do for a day', () => {
  const lost = run('confirm-lost');
  const { draft_id: draftId } = lost.propose().body;
  assert.equal(lost.confirm(draftId), null);
  assert.equal(lost.questions().length, 5);
  assert.equal(lost.confirm(draftId).body.version, 1);
  const { propose } = run('viewonly');
  assert.deepEqual(propose(), { status: 403, body: { detail: 'ACCESS_DENIED' } });
  assert.deepEqual(run('draft-422').propose(), invalid('text', 'TOO_LONG'));
});
