import assert from 'node:assert/strict';
import test from 'node:test';
import type { SavedProfile } from '../../../integration/health/health-contract.ts';
import type { NutritionProfile } from '../../../integration/nutrition/profile-contract.ts';
import {
  disagreement, isChanged, isNothing, nutritionFacts, problemOf, profileFacts, profileOf, reviewOf, sectionsWord, startChoice, toggled,
  type Choice, type ChoiceFacts,
} from './profile-choice-model.ts';

const ALL = ['WATER', 'URINE', 'MEALS', 'LIMITS', 'EXPLANATION'] as const;
const STANDARD: SavedProfile = { kind: 'STANDARD', label: null, doctor: null, dueDate: null, sections: [] };
const CARE: SavedProfile = { kind: 'CARE', label: 'Una condición de ejemplo', doctor: 'el médico de cabecera', dueDate: null, sections: [...ALL] };
const PREGNANCY: SavedProfile = { kind: 'PREGNANCY', label: null, doctor: null, dueDate: '2027-05-07', sections: ['EXPLANATION'] };

const GENERAL = { mode: 'GENERAL', dueDate: null, hasGoal: false, hasEarlierWeight: false } as const;
const facts = (saved: SavedProfile | null, change: Partial<ChoiceFacts> = {}): ChoiceFacts => ({ saved, hasSettings: true, nutrition: GENERAL, ...change });
const choose = (change: Partial<Choice>, from: ChoiceFacts = facts(STANDARD)) => ({ ...startChoice(from), ...change }) as Choice & { kind: 'CARE' };

// --- the form ---

test('the form opens on what is set now', () => {
  assert.equal(startChoice(facts(null)).kind, 'STANDARD');
  assert.equal(startChoice(facts(STANDARD)).kind, 'STANDARD');
  const care = startChoice(facts({ ...CARE, sections: ['MEALS'] }, { nutrition: { ...GENERAL, mode: 'DOCTOR' } }));
  assert.deepEqual([care.kind, care.label, care.doctor, care.sections], ['CARE', CARE.label, CARE.doctor, ['MEALS']]);
  const pregnancy = startChoice(facts(PREGNANCY, { nutrition: { ...GENERAL, mode: 'PREGNANCY', dueDate: '2027-05-07' } }));
  assert.deepEqual([pregnancy.kind, pregnancy.dueDate], ['PREGNANCY', '2027-05-07']);
});

test('nobody\'s words are filled in: an illness and its doctor are empty, and everything to note is on', () => {
  const { label, doctor, dueDate, sections, timezone } = startChoice(facts(null, { hasSettings: false }));
  assert.deepEqual([label, doctor, dueDate, sections, timezone], ['', '', '', [...ALL], '']);
});

test('when the two do not agree nothing is chosen, and the line says what each one has', () => {
  const nutrition = { ...GENERAL, mode: 'PREGNANCY', dueDate: '2027-05-07' } as const;
  const apart = facts(STANDARD, { nutrition });
  assert.equal(disagreement(apart), 'Nutrición: Embarazo, 7 may 2027. Salud: Estándar.');
  assert.deepEqual([startChoice(apart).kind, startChoice(apart).dueDate], [null, '2027-05-07']);
  assert.equal(disagreement(facts(CARE)), 'Nutrición: Estándar. Salud: Con una enfermedad.');
  assert.equal(disagreement(facts({ ...PREGNANCY, dueDate: '2027-05-08' }, { nutrition })), 'Nutrición: Embarazo, 7 may 2027. Salud: Embarazo, 8 may 2027.');
  assert.equal(disagreement(facts(null, { nutrition: { ...GENERAL, mode: 'DOCTOR' } })), 'Nutrición: Con una enfermedad. Salud: Estándar.', 'settings without a profile count as standard');
  assert.equal(disagreement(facts(null)), null);
  assert.equal(disagreement(facts(PREGNANCY, { nutrition })), null);
});

test('with two dates none is filled in: the notice shows both, and a person decides', () => {
  const nutrition = { ...GENERAL, mode: 'PREGNANCY', dueDate: '2027-05-07' } as const;
  const two = startChoice(facts({ ...PREGNANCY, dueDate: '2027-05-08' }, { nutrition }));
  assert.deepEqual([two.kind, two.dueDate], [null, '']);
  // One date only is not another opinion about it.
  assert.equal(startChoice(facts(PREGNANCY)).dueDate, '2027-05-07');
  assert.equal(startChoice(facts(PREGNANCY, { nutrition })).dueDate, '2027-05-07');
});

test('where nobody chose in Salud yet, the form opens on what Nutrición has, and says nothing of a difference', () => {
  const opens = (mode: 'GENERAL' | 'PREGNANCY' | 'DOCTOR') => {
    const first = facts(null, { hasSettings: false, nutrition: { ...GENERAL, mode, dueDate: mode === 'PREGNANCY' ? '2027-05-07' : null } });
    const { kind, label, doctor, dueDate } = startChoice(first);
    return [disagreement(first), kind, label, doctor, dueDate];
  };
  assert.deepEqual(opens('GENERAL'), [null, 'STANDARD', '', '', '']);
  assert.deepEqual(opens('PREGNANCY'), [null, 'PREGNANCY', '', '', '2027-05-07']);
  assert.deepEqual(opens('DOCTOR'), [null, 'CARE', '', '', ''], 'which illness is for a person to say');
});

test('the facts of Nutrición: no profile there is a standard one', () => {
  assert.deepEqual(nutritionFacts({ presence: 'ABSENT' }), GENERAL);
  const inputs = { goal: 'LOSE_FAT', prePregnancyWeightKg: '60' } as NutritionProfile['inputs'];
  const profile = { mode: 'PREGNANCY', dueDate: '2027-05-07', inputs } as NutritionProfile;
  assert.deepEqual(nutritionFacts({ presence: 'PRESENT', profile }), { mode: 'PREGNANCY', dueDate: '2027-05-07', hasGoal: true, hasEarlierWeight: true });
});

test('what is missing, one thing at a time', () => {
  const problem = (change: Partial<Choice>, hasSettings = true) => problemOf(choose(change), { hasSettings })?.field;
  assert.equal(problem({ kind: null }), 'kind');
  assert.equal(problem({ kind: 'CARE' }), 'label');
  assert.equal(problem({ kind: 'CARE', label: '   ' }), 'label');
  assert.equal(problem({ kind: 'CARE', label: 'x' }), undefined);
  assert.equal(problem({ kind: 'CARE', label: 'ñ'.repeat(60), doctor: 'ñ'.repeat(40) }), undefined);
  assert.equal(problem({ kind: 'CARE', label: 'x', doctor: 'ñ'.repeat(41) }), 'doctor');
  // What another profile does not ask for is not sent, so it is not looked at.
  assert.equal(problem({ kind: 'STANDARD', label: 'ñ'.repeat(70), doctor: 'ñ'.repeat(70) }), undefined);
  assert.equal(problem({ kind: 'PREGNANCY' }), 'dueDate');
  assert.equal(problem({ kind: 'STANDARD' }), undefined);
  assert.equal(problem({ kind: 'STANDARD' }, false), 'timezone');
  assert.equal(problem({ kind: 'STANDARD', timezone: 'America/Bogota' }, false), undefined);
});

test('a text longer than the service takes says by how much', () => {
  assert.deepEqual(problemOf(choose({ kind: 'CARE', label: ` ${'😀'.repeat(65)} ` }), { hasSettings: true }), {
    field: 'label', text: 'Es muy largo: quita 5 letras.',
  });
});

test('what is noted: a word for all, for some and for none, always in the same order', () => {
  assert.deepEqual([sectionsWord(ALL), sectionsWord(['WATER', 'MEALS']), sectionsWord([])], ['Todo', '2 de 5', 'Lo básico']);
  assert.deepEqual(toggled(['WATER', 'LIMITS'], 'MEALS'), ['WATER', 'MEALS', 'LIMITS']);
  assert.deepEqual(toggled(['WATER', 'LIMITS'], 'WATER'), ['LIMITS']);
});

test('the form knows whether somebody changed it', () => {
  const opened = startChoice(facts(STANDARD));
  assert.equal(isChanged({ ...opened }, opened), false);
  assert.equal(isChanged({ ...opened, kind: 'CARE' }, opened), true);
  assert.equal(isChanged({ ...opened, sections: ['WATER'] }, opened), true);
});

// --- what is sent ---

test('only what belongs to the kind is sent', () => {
  const typed = { label: '  Una condición de ejemplo ', doctor: ' ', dueDate: '2027-05-07', sections: ['MEALS' as const] };
  assert.deepEqual(profileOf(choose({ ...typed, kind: 'CARE' }), facts(STANDARD)), {
    kind: 'CARE', label: 'Una condición de ejemplo', doctor: null, dueDate: null, sections: ['MEALS'],
  });
  assert.deepEqual(profileOf(choose({ ...typed, kind: 'PREGNANCY' }), facts(STANDARD)), {
    kind: 'PREGNANCY', label: null, doctor: null, dueDate: '2027-05-07', sections: ['EXPLANATION'],
  });
  assert.deepEqual(profileOf(choose({ ...typed, kind: 'STANDARD' }), facts(CARE)), STANDARD);
});

test('what is saved and not on the screen stays while the kind stays', () => {
  const saved: SavedProfile = { ...PREGNANCY, doctor: 'la doctora', sections: ['WATER', 'EXPLANATION'] };
  assert.deepEqual(profileOf(choose({ kind: 'PREGNANCY', dueDate: '2027-05-09' }), facts(saved)), { ...saved, dueDate: '2027-05-09' });
  assert.equal(profileOf(choose({ kind: 'STANDARD' }), facts({ ...STANDARD, doctor: 'la doctora' })).doctor, 'la doctora');
});

test('the time zone is sent only for the first settings', () => {
  const choice = choose({ kind: 'STANDARD', timezone: 'America/Bogota' });
  assert.equal(profileOf(choice, facts(null, { hasSettings: false })).timezone, 'America/Bogota');
  assert.equal('timezone' in profileOf(choice, facts(STANDARD)), false);
});

// --- the review ---

test('the review names what changes in each area, also what goes away', () => {
  const nutrition = { mode: 'PREGNANCY', dueDate: '2027-05-07', hasGoal: false, hasEarlierWeight: true } as const;
  assert.deepEqual(reviewOf({ nutrition, before: PREGNANCY, after: CARE }, undefined), {
    nutrition: ['Ya no se calculan metas. Las pone el médico.', 'Se borra la fecha prevista de parto.', 'Se borra el peso de antes del embarazo.'],
    health: [
      { what: 'Perfil', value: 'Con una enfermedad', before: 'Embarazo' },
      { what: '¿Cuál?', value: 'Una condición de ejemplo', before: null },
      { what: 'Médico', value: 'el médico de cabecera', before: null },
      { what: 'Fecha prevista', value: 'se quita', before: '7 may 2027' },
      { what: 'Se anota', value: 'Agua, Orina, Comidas, Límites del médico y Entender', before: 'Entender' },
    ],
    keeps: null,
  });
  const back = reviewOf({ nutrition: { ...GENERAL, mode: 'DOCTOR' }, before: CARE, after: STANDARD }, undefined);
  assert.deepEqual(back.nutrition, ['Se calculan metas para su edad y peso.']);
  assert.deepEqual(back.health.map(({ what, value }) => [what, value]), [
    ['Perfil', 'Estándar'], ['¿Cuál?', 'se quita'], ['Médico', 'se quita'], ['Se anota', 'lo básico'],
  ]);
  assert.equal(back.keeps, 'Lo que ya está anotado no se borra.');
});

test('a goal that Nutrición clears is named, and one it keeps is not', () => {
  const nutrition = { ...GENERAL, hasGoal: true };
  assert.deepEqual(reviewOf({ nutrition, before: STANDARD, after: PREGNANCY }, undefined).nutrition, [
    'Se calculan metas del embarazo, según la semana.', 'Fecha prevista de parto: 7 may 2027.', 'Se borra el objetivo que tenía elegido.',
  ]);
  assert.deepEqual(reviewOf({ nutrition, before: STANDARD, after: STANDARD }, undefined).nutrition, []);
});

test('only another date, only another word, the first settings, and nothing at all', () => {
  const nutrition = { ...GENERAL, mode: 'PREGNANCY', dueDate: '2027-05-07' } as const;
  const date = reviewOf({ nutrition, before: PREGNANCY, after: { ...PREGNANCY, dueDate: '2027-05-09' } }, undefined);
  assert.deepEqual([date.nutrition, date.health], [
    ['Fecha prevista de parto: 9 may 2027.'], [{ what: 'Fecha prevista', value: '9 may 2027', before: '7 may 2027' }],
  ]);
  const doctor = { ...GENERAL, mode: 'DOCTOR' } as const;
  const word = reviewOf({ nutrition: doctor, before: CARE, after: { ...CARE, doctor: 'la doctora' } }, undefined);
  assert.deepEqual([word.nutrition, word.health], [[], [{ what: 'Médico', value: 'la doctora', before: 'el médico de cabecera' }]]);
  const first = reviewOf({ nutrition: GENERAL, before: null, after: STANDARD }, 'America/Bogota');
  assert.deepEqual(first.health, [
    { what: 'Perfil', value: 'Estándar', before: null }, { what: 'Se anota', value: 'lo básico', before: null },
    { what: 'Zona horaria', value: 'America, Bogota', before: null },
  ]);
  assert.equal(isNothing(first), false);
  assert.equal(isNothing(reviewOf({ nutrition: GENERAL, before: null, after: STANDARD }, undefined)), true);
});

// --- for whoever may only look ---

test('what is set, for somebody who may not change it', () => {
  assert.equal(profileFacts(null), null);
  assert.deepEqual(profileFacts(STANDARD), { title: 'Estándar', about: 'Metas calculadas para su edad y peso.', lines: [] });
  assert.deepEqual(profileFacts(CARE)?.lines.map(({ what }) => what), ['¿Cuál?', 'Médico', 'Se anota']);
  assert.deepEqual(profileFacts(PREGNANCY)?.lines, [{ what: 'Fecha prevista', value: '7 may 2027' }]);
});
