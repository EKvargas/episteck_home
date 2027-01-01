import assert from 'node:assert/strict';
import test from 'node:test';
import type { DayView, Symptom } from '../../../integration/health/health-contract.ts';
import type { WriteErrorCode } from '../../../integration/health/write-guard.ts';
import { agoWords, breathlessAlerts, conflictText, dayLabel, formAlerts, joinAlerts, lastSaved, refusalText, refusedField } from './fill-messages.ts';
import { startFill, toggleSymptom, type FillState } from './fill-model.ts';

const NOW = new Date('2027-01-15T19:20:00Z');
const DAY: DayView = {
  date: '2027-01-15', version: 0, savedBy: null, savedByName: null, savedAt: null, payload: {}, doses: [], otherPills: [], bp: null,
  weightG: null, water: null, urine: null, meals: null, symptoms: null, alerts: [], planVersion: null, planChanged: false,
};
const SETTINGS = { timezone: 'America/Bogota', momentTimes: null, waterBottleMl: null, urineBottleMl: null };
const before = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

test('how long ago, in whole minutes, hours or the date', () => {
  assert.equal(agoWords(before(0.5), NOW, 'America/Bogota'), 'hace un momento');
  assert.equal(agoWords(before(1), NOW, 'America/Bogota'), 'hace 1 minuto');
  assert.equal(agoWords(before(2.9), NOW, 'America/Bogota'), 'hace 2 minutos');
  assert.equal(agoWords(before(59), NOW, 'America/Bogota'), 'hace 59 minutos');
  assert.equal(agoWords(before(60), NOW, 'America/Bogota'), 'hace 1 hora');
  assert.equal(agoWords(before(23 * 60 + 59), NOW, 'America/Bogota'), 'hace 23 horas');
  assert.equal(agoWords(before(24 * 60), NOW, 'America/Bogota'), 'el 14 ene');
  // The clock of a phone that is behind.
  assert.equal(agoWords(before(-3), NOW, 'America/Bogota'), 'hace un momento');
});

test('who saved the day in between, and that nothing of this form was saved', () => {
  const saved = { savedBy: 'PSN-00002', savedByName: 'Luz', savedAt: before(2) };
  const text = (view: Parameters<typeof conflictText>[0]) => conflictText(view, 'PSN-00001', NOW, 'America/Bogota');
  assert.equal(text(saved), 'Luz guardó este día hace 2 minutos. No se guardó nada tuyo todavía.');
  assert.equal(text({ ...saved, savedByName: null }), 'Otra persona de la familia guardó este día hace 2 minutos. No se guardó nada tuyo todavía.');
  assert.equal(text({ ...saved, savedBy: 'PSN-00001' }), 'Guardaste este día en otro sitio hace 2 minutos. No se guardó nada de esta pantalla todavía.');
  assert.equal(text({ savedBy: null, savedByName: null, savedAt: null }), 'Alguien guardó este día mientras lo llenabas. No se guardó nada tuyo todavía.');
});

const refused = (field: string, reason = 'OUT_OF_RANGE', payload: object = {}) => refusedField({ error: 'INVALID_FIELD', field, reason }, payload, 'MEALS');

test('who saved the day last, and when, is said once and for the day, by the clock of the person', () => {
  const line = (saved: Partial<DayView>, viewer = 'PSN-00001') => lastSaved({ ...DAY, ...saved }, viewer, NOW, 'America/Bogota');
  const saved = { savedBy: 'PSN-00002', savedByName: 'Luz', savedAt: '2027-01-15T19:12:00Z' };
  assert.equal(line(saved), 'Último en guardar: Luz, 2:12 p. m.');
  assert.equal(line(saved, 'PSN-00002'), 'Último en guardar: tú, 2:12 p. m.');
  assert.equal(line({ ...saved, savedByName: null }), 'Último en guardar: otra persona de la familia, 2:12 p. m.');
  // Yesterday in Bogota, though it is already the 15th in UTC.
  assert.equal(line({ ...saved, savedAt: '2027-01-15T03:00:00Z' }), 'Último en guardar: Luz, 14 ene, 10 p. m.');
  assert.equal(line({}), null);
});

test('a refused field opens its tab and names the field of the form', () => {
  const rows = { bp: [{ moment: 'NIGHT', systolic: 1 }] };
  const cases: [ReturnType<typeof refused>, string | null, string | null][] = [
    [refused('water.opening_ml'), 'WATER', 'water.opening'],
    [refused('water.closing_ml'), 'WATER', 'water.closing'],
    [refused('water.refills_left_ml.1'), 'WATER', 'water.refills.1'],
    [refused('water.other_ml'), 'WATER', 'water.other'],
    [refused('water.other_text', 'TOO_LONG'), 'WATER', 'water.otherText'],
    [refused('water', 'NEGATIVE_TOTAL'), 'WATER', 'water.closing'],
    [refused('urine.voids', 'TOO_MANY'), 'URINE', null],
    [refused('bp.0.systolic', 'OUT_OF_RANGE', rows), 'PRESSURE', 'bp.NIGHT.systolic'],
    [refused('bp.0.diastolic', 'NOT_BELOW_SYSTOLIC', rows), 'PRESSURE', 'bp.NIGHT.diastolic'],
    [refused('bp.4.systolic', 'OUT_OF_RANGE', rows), 'PRESSURE', null],
    [refused('weight_g'), 'PRESSURE', 'weight'],
    [refused('meals.LUNCH', 'TOO_LONG'), 'MEALS', 'meals.LUNCH'],
    [refused('symptoms.text', 'TOO_LONG'), 'MEALS', 'symptoms.text'],
    [refused('doses.e.time', 'INVALID_TIME'), 'PILLS', null],
    [refused('settings.timezone', 'MISSING'), null, null],
    [refused('sleep.hours'), null, null],
  ];
  for (const [one, tab, field] of cases) assert.deepEqual([one.tab, one.field], [tab, field], one.text);
  assert.equal(refusedField({ error: 'INVALID_FIELD', field: 'symptoms.text' }, {}, 'SYMPTOMS').tab, 'SYMPTOMS');
  assert.equal(refusedField({ error: 'INVALID_FIELD' }, {}, 'MEALS').tab, null);
});

test('a refused field is said in Spanish, never with the code of the service', () => {
  assert.equal(refused('water', 'NEGATIVE_TOTAL').text, 'Queda más agua de la que había al empezar. ¿La rellenaste?');
  assert.equal(refused('water.closing_ml').text, 'Este dato no se aceptó: va de 0 a 10000 ml.');
  assert.equal(refused('doses.e.state', 'UNKNOWN_ITEM').text, 'La lista de pastillas cambió. Abre el día otra vez para ver la nueva.');
  assert.equal(refused('key', 'IN_FUTURE').text, 'Ese día todavía no ha empezado donde vive esta persona.');
  for (const field of ['water.closing_ml', 'bp.0.pulse', 'weight_g', 'meals.LUNCH', 'urine.voids.3.time', 'sleep.hours', 'doses']) {
    for (const reason of ['OUT_OF_RANGE', 'TOO_LONG', 'INVALID_TYPE', 'SOMETHING_NEW']) {
      assert.doesNotMatch(refused(field, reason).text, /_|[A-Z]{3}|undefined|null/, `${field} ${reason}`);
    }
  }
});

const PLACE = { name: 'Persona b', isOwn: false, isUnknown: false };
const all: WriteErrorCode[] = [
  'BAD_REQUEST', 'SESSION_INVALID', 'ACCESS_DENIED', 'FORBIDDEN_ORIGIN', 'NOT_FOUND', 'TOO_LARGE', 'SERVICE_UNAVAILABLE',
];

test('a draft that failed saved nothing, and what was entered is still there', () => {
  for (const error of all) assert.match(refusalText('draft', error, PLACE), /No se guardó nada/, error);
  assert.equal(refusalText('draft', 'ACCESS_DENIED', PLACE), 'Solo puedes ver los datos de Persona b. No se guardó nada.');
  assert.equal(refusalText('draft', 'ACCESS_DENIED', { ...PLACE, isOwn: true }), 'Solo puedes ver estos datos. No se guardó nada.');
  assert.match(refusalText('draft', 'SESSION_INVALID', PLACE), /otra pestaña/);
  assert.match(refusalText('draft', 'SERVICE_UNAVAILABLE', PLACE), /sigue aquí/);
});

test('a yes without an answer never says that nothing was saved', () => {
  const unknown = { ...PLACE, isUnknown: true };
  assert.equal(refusalText('confirm', 'SERVICE_UNAVAILABLE', PLACE), 'No llegó respuesta: no se sabe si el día se guardó. Toca Reintentar. No se guarda dos veces.');
  // Whatever comes after it, until an answer says the version.
  for (const error of all) assert.doesNotMatch(refusalText('confirm', error, unknown), /no se guardó nada/i, error);
  assert.match(refusalText('confirm', 'SESSION_INVALID', unknown), /no se sabe si el día se guardó/);
  assert.match(refusalText('confirm', 'SESSION_INVALID', PLACE), /No se guardó nada/);
  // A question says its own name.
  assert.match(refusalText('confirm', 'SERVICE_UNAVAILABLE', { ...PLACE, what: 'la pregunta' }), /no se sabe si la pregunta se guardó/);
  assert.match(refusalText('confirm', 'SESSION_INVALID', { ...unknown, what: 'la pregunta' }), /no se sabe si la pregunta se guardó/);
});

test('"Falta de aire" asks for a call at once: now for today and yesterday, by the rule of an older day before them', () => {
  const facts = { today: { date: '2027-01-15' }, targets: { payload: { doctorPhone: '000 111', emergencyPhone: '000' } }, profile: { doctor: null } };
  const on = (date: string, flags: Symptom[] = ['BREATHLESSNESS']) => {
    const start = startFill({ ...DAY, date }, SETTINGS);
    return breathlessAlerts(flags.reduce(toggleSymptom, start), facts, NOW).map(({ code, text }) => [code, text]);
  };
  assert.deepEqual(on('2027-01-15'), [['CALL_NOW', 'Falta de aire: llama al médico o a emergencias ahora']]);
  assert.deepEqual(on('2027-01-14'), [['CALL_NOW', 'Falta de aire ayer: llama al médico o a emergencias ahora']]);
  assert.deepEqual(on('2027-01-12'), [['CALL_DOCTOR', 'Falta de aire del 12 ene: llama al médico']]);
  assert.deepEqual(on('2027-01-15', ['DIZZINESS']), []);

  // On the other tabs only what was marked just now: a mark that was saved has its warning on Hoy.
  const marked = toggleSymptom(startFill(DAY, SETTINGS), 'BREATHLESSNESS');
  const saved = startFill({ ...DAY, symptoms: { flags: ['BREATHLESSNESS'], text: '' } }, SETTINGS);
  const count = (state: FillState, isOnTab: boolean) => breathlessAlerts(state, facts, NOW, isOnTab).length;
  assert.deepEqual([count(marked, true), count(marked, false), count(saved, true), count(saved, false)], [1, 1, 1, 0]);
});

test('a "Falta de aire" that was only listed, not saved, warns on every tab until the list is gone', () => {
  const facts = { today: { date: '2027-01-15' }, targets: null, profile: { doctor: null } };
  const fresh = startFill(DAY, SETTINGS);
  const listed = toggleSymptom(fresh, 'BREATHLESSNESS');
  const count = (earlier: FillState[], fill = fresh, isOnTab = false) => formAlerts(fill, earlier, facts, NOW, isOnTab).length;
  assert.deepEqual([count([listed]), count([listed], fresh, true)], [1, 1]);
  const dizzy = toggleSymptom(fresh, 'DIZZINESS');
  assert.deepEqual([count([]), count([dizzy])], [0, 0]);
  assert.equal(count([listed], listed), 1, 'marked again it is one warning');
  // A second list does not take it away, wherever it is in them, and two of them are one warning.
  assert.deepEqual([count([listed, dizzy]), count([dizzy, listed]), count([listed, listed])], [1, 1, 1]);
  // It was saved before, so it was not lost with the other entries, and Hoy has it.
  const saved = startFill({ ...DAY, symptoms: { flags: ['BREATHLESSNESS'], text: '' } }, SETTINGS);
  assert.equal(count([toggleSymptom(saved, 'DIZZINESS')]), 0);
});

test('a call to the doctor on the review does not take the place of the one to emergencies', () => {
  const alert = (code: 'CALL_NOW' | 'CALL_DOCTOR', text: string) => ({ code, text, when: 'today' });
  const [breath, pressure] = [alert('CALL_NOW', 'Falta de aire'), alert('CALL_DOCTOR', 'Presión 185/79')];
  assert.deepEqual(joinAlerts([pressure], [breath]), [breath, pressure]);
  assert.deepEqual(joinAlerts([breath, pressure], [breath]), [breath, pressure]);
  assert.deepEqual(joinAlerts([pressure], []), [pressure]);
});

test('a day is named beside the date, and never "Hoy" once it is over', () => {
  assert.equal(dayLabel('2027-01-15', '2027-01-15'), 'Hoy, 15 ene');
  assert.equal(dayLabel('2027-01-15', '2027-01-16'), 'Ayer, 15 ene');
  assert.equal(dayLabel('2027-01-13', '2027-01-15'), 'Mié 13 ene');
  assert.equal(dayLabel('2026-12-30', '2027-01-15'), 'Mié 30 dic 2026');
});
