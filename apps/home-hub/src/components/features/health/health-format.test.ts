import assert from 'node:assert/strict';
import test from 'node:test';
import type { Profile } from '../../../integration/health/health-contract.ts';
import {
  askDoctor, atClock, callDoctor, clock, dated, dayName, decimalText, kilos, litres, millilitres, missingLimits, phoneHref,
  printPath, rangeText, saludPath, saludTabs, savedBy, savedLine, sentence, shortened,
} from './health-format.ts';

const PROFILE: Profile = { kind: 'STANDARD', label: null, doctor: null, dueDate: null, sections: [], weeks: null };

test('quantities use the decimal comma and the thousands point', () => {
  assert.equal(millilitres(1150), '1.150 ml');
  assert.equal(millilitres(750), '750 ml');
  assert.equal(litres(1500), '1,5\u00a0L');
  assert.equal(litres(1000), '1\u00a0L');
  assert.equal(litres(750), '0,75\u00a0L');
  assert.equal(kilos(70500), '70,5 kg');
  assert.equal(kilos(70000), '70 kg');
});

test('an hour inside a sentence takes "la" for one o\'clock and "las" for the others', () => {
  assert.equal(atClock('08:40'), 'a las 8:40');
  assert.equal(atClock('13:15'), 'a la 1:15 p. m.');
  assert.equal(atClock('01:05'), 'a la 1:05');
  assert.equal(atClock('00:30'), 'a las 12:30 a. m.');
});

test('a clock time is short in the morning and says "p. m." after noon', () => {
  assert.equal(clock('08:05'), '8:05');
  assert.equal(clock('09:00'), '9:00');
  assert.equal(clock('12:02'), '12:02 p. m.');
  assert.equal(clock('13:15'), '1:15 p. m.');
  assert.equal(clock('18:00'), '6 p. m.');
  assert.equal(clock('00:30'), '12:30 a. m.');
});

test('a sentence ends in one full stop, also after "p. m."', () => {
  assert.equal(sentence('Hoy: tomada 1:10 p. m.'), 'Hoy: tomada 1:10 p. m.');
  assert.equal(sentence('Hoy: tomada 8:00'), 'Hoy: tomada 8:00.');
});

test('the doctor is named with the word of the profile, or as "el médico"', () => {
  const named = (doctor: string): Profile => ({ ...PROFILE, doctor });
  assert.equal(askDoctor(PROFILE), 'Consulta este resultado con el médico');
  assert.equal(askDoctor(named('el especialista')), 'Consulta este resultado con el especialista');
  assert.equal(callDoctor(PROFILE), 'Llamar al médico');
  assert.equal(callDoctor(named('el especialista')), 'Llamar al especialista');
  assert.equal(callDoctor(named('El médico de cabecera')), 'Llamar al médico de cabecera');
  assert.equal(callDoctor(named('la doctora')), 'Llamar a la doctora');
  assert.equal(callDoctor(named('Luz')), 'Llamar a Luz');
  // It only begins like an article.
  assert.equal(callDoctor(named('Laboratorio b')), 'Llamar a Laboratorio b');
});

/**
 * What each text dials, or null for no link: the rules of `phone` in services/health/app/domain/validate.py.
 * Made-up numbers. `shortest` is 3 for an emergency number.
 */
const DIALED: { about: string; shortest?: number; cases: [string | null, string | null][] }[] = [
  {
    about: 'one number, as people write it',
    cases: [
      ['0000-1234567', '00001234567'], ['(0000) 123 4567', '00001234567'], ['0000 123.45.67', '00001234567'],
      ['0001 765 43 21', '00017654321'], ['0001 - 765 43 21', '00017654321'], ['0002 12 34 56 78', '000212345678'],
      ['000 111 222', '000111222'], ['  5551234\n', '5551234'], ['000 111 222 333', '000111222333'],
      // The field holds one number, so these digits are part of it.
      ['000 1234567-12', '000123456712'], ['555 1234 12', '555123412'],
    ],
  },
  {
    about: 'one number with its country',
    cases: [
      ['+58 000 1234567', '+580001234567'], ['+58 (000) 123 4567', '+580001234567'], ['+58 100 1234567', '+581001234567'],
      ['+58 (100) 123 4567', '+581001234567'], ['+581001234567', '+581001234567'], ['+33 1 00 11 22 33', '+33100112233'],
      ['0099 100 1234567', '00991001234567'],
      // The one 0 after a country that people write and nobody dials.
      ['+49 (0)176 1234567', '+491761234567'], ['+49(0)1761234567', '+491761234567'], ['0099 (0)100 1234567', '00991001234567'],
      ['+58 0100 1234567', null], ['+58 (0100) 123 4567', null], ['+58 0 100 1234567', null], ['+58-0100-1234567', null],
      ['+49 (0)0176 1234567', null], ['0099 0100 1234567', null], ['+0100 123 4567', null],
      // Separators may follow 00 as they follow a +.
      ['00 49 176 1234567', '00491761234567'], ['0049 (0)176 1234567', '00491761234567'],
      ['00 49 (0)176 1234567', '00491761234567'], ['00 58 (0)100 1234567', '00581001234567'],
      ['00 49 (0)0176 1234567', null], ['00 58 0100 1234567', null], ['00-58-0100-1234567', null],
      ['00 58 (0100) 123 4567', null], ['(00) 58 0100 1234567', null],
    ],
  },
  {
    about: 'two numbers have no link',
    cases: [
      '0000 1234567 / 0001 7654321', '0000 1234567, 0001 7654321', '0000 1234567; 0001 7654321', '0000 1234567\n0001 7654321',
      '0000 1234567 o 0001 7654321', '0000 1234567 y 0001 7654321', '0000 1234567 - 0001 7654321', '0000 1234567 0001 7654321',
      '0000 1234567 (casa) 0001 7654321', '0000 1234567 +99 100 1234567', '555-1234/555-5678', '555 1234 555 5678',
    ].map((text) => [text, null]),
  },
  {
    about: 'a number is not looked for inside a text',
    cases: [
      '555 1234 ext. 12', '555 1234 x12', '555 1234 int. 3', '555 1234 #3', '0000 123 4567 (24 h)', '0001 765 43 21 (8 a 5)',
      '555 1234 (24 h)', '000 111 222 (24 h)', '0001 765 4321 8 a 5', '000 111 222 24 h', '000 111 222 08:00',
      '24 h: 0000 1234567', 'Casa: 0000 1234567', 'Horario 0800 - 1700: 0000 1234567', '15-03-2025: 0001 1234567',
      'CI 12.345.678 tel 0001 1234567', 'por la tarde', 'javascript:x',
    ].map((text) => [text, null]),
  },
  {
    about: 'too short, too long or not written as a number',
    cases: [
      [null, null], ['', null], ['  ', null], ['555', null], ['112', null], ['112233', null],
      ['0000 123 4567 12', null], ['0100 123 4567 12', null],
      ['+99 100 111 222 33', '+9910011122233'], ['+99 100 111 222 333', null], ['+99 (0)100 111 222 33', '+9910011122233'],
      ['0099 100 111 222 33', '009910011122233'], ['0099 100 111 222 333', null],
      ['(+99) 100 1234567', null], ['00+11', null], ['99+100 1234567', null], ['++99 100 1234567', null], ['+', null],
      ['()', null], ['- - -', null], ['0000\t1234567', null], ['0000–1234567', null],
    ],
  },
  {
    about: 'an emergency number may be short, and then it stands alone',
    shortest: 3,
    cases: [
      ['000', '000'], ['112', '112'], [' 911 ', '911'], ['112233', '112233'], ['0000 1234567', '00001234567'], ['000 111 222', '000111222'],
      ['911 171', null], ['911 - 171', null], ['911-171', null], ['911 (171)', null], ['911 / 171', null],
      ['112 (24 h)', null], ['112 24 h', null], ['12', null], ['+112', null],
    ],
  },
];

for (const { about, shortest, cases } of DIALED) {
  test(`the phone link: ${about}`, () => {
    // The whole table at once, so that a failure shows every text that is dialed wrong.
    assert.deepEqual(
      cases.map(([text]) => [text, phoneHref(text, shortest)]),
      cases.map(([text, dialed]) => [text, dialed && `tel:${dialed}`]),
    );
  });
}

test('who saved a day: tú, the name the family uses, or another person of the family', () => {
  const view = { savedBy: 'PSN-00002', savedByName: 'Luz' };
  assert.equal(savedBy(view, 'PSN-00002'), 'tú');
  assert.equal(savedBy(view, 'PSN-00001'), 'Luz');
  assert.equal(savedBy({ ...view, savedByName: null }, 'PSN-00001'), 'otra persona de la familia');
});

test('who saved it, as one line', () => {
  assert.equal(savedLine({ savedBy: 'PSN-00002', savedByName: 'Luz' }, 'PSN-00001'), 'Lo guardó Luz');
  assert.equal(savedLine({ savedBy: 'PSN-00002', savedByName: 'Luz' }, 'PSN-00002'), 'Lo guardaste tú');
  assert.equal(savedLine({ savedBy: 'PSN-00002', savedByName: null }, 'PSN-00001'), 'Lo guardó otra persona de la familia');
});

test('four tabs in order, and Entender only with its section', () => {
  assert.deepEqual(saludTabs(PROFILE).map((tab) => tab.label), ['Hoy', 'Días', 'Exámenes', 'Citas']);
  const care: Profile = { ...PROFILE, sections: ['EXPLANATION'] };
  assert.deepEqual(saludTabs(care).map((tab) => tab.label), ['Hoy', 'Días', 'Exámenes', 'Citas', 'Entender']);
  assert.deepEqual(saludTabs(care).map((tab) => tab.path), [
    '/health', '/health/dias', '/health/examenes', '/health/citas', '/health/entender',
  ]);
});

test('a link keeps the chosen person, and only that', () => {
  assert.equal(saludPath('/health/dias', null), '/health/dias');
  assert.equal(saludPath('/health/dias', 'PSN-00002'), '/health/dias?person=PSN-00002');
});

test('a link can also name what it opens, after the person', () => {
  assert.equal(saludPath('/health/dias', null, { dia: '2027-01-13' }), '/health/dias?dia=2027-01-13');
  assert.equal(printPath('medico', 'PSN-00002'), '/health/imprimir?person=PSN-00002&hoja=medico');
  assert.equal(
    saludPath('/health/examenes', 'PSN-00002', { examen: 'UREA', todos: '1' }),
    '/health/examenes?person=PSN-00002&examen=UREA&todos=1',
  );
});

test('a date has its year when that is not the year of today, or when today is not known', () => {
  assert.equal(dated('2027-01-13', '2027-01-15'), '13 ene');
  assert.equal(dated('2026-12-28', '2027-01-15'), '28 dic 2026');
  assert.equal(dated('2027-01-13', undefined), '13 ene 2027');
  assert.equal(dayName('2027-01-13', '2027-01-15'), 'Mié 13 ene');
  assert.equal(dayName('2026-12-28', '2027-01-15'), 'Lun 28 dic 2026');
});

test('a limit or a range reads with the decimal comma, also with one side only', () => {
  assert.equal(decimalText('5.5'), '5,5');
  assert.equal(rangeText('3.5', '5.1'), '3,5 a 5,1');
  assert.equal(rangeText(null, '5'), 'hasta 5');
  assert.equal(rangeText('12', null), 'desde 12');
  assert.equal(rangeText(null, null), null);
});

test('a long text is cut between two words, and a short one is not cut', () => {
  assert.equal(shortened('Nota de ejemplo.', 40), null);
  assert.equal(shortened('Una nota de ejemplo que sigue y sigue', 20), 'Una nota de ejemplo…');
  assert.equal(shortened('a'.repeat(50), 20), `${'a'.repeat(20)}…`);
  // Many short lines are long too.
  assert.equal(shortened('uno\ndos\ntres\ncuatro\ncinco', 40), 'uno\ndos\ntres…');
});

test('what the doctor did not say is one line with the names, in singular or plural, and water is called no limit', () => {
  assert.equal(missingLimits([]), null);
  assert.equal(missingLimits(['WATER']), 'Falta 1 dato del médico: agua');
  assert.equal(missingLimits(['BP', 'POTASSIUM']), 'Faltan 2 datos del médico: presión y potasio');
  assert.equal(missingLimits(['BP', 'WATER', 'POTASSIUM']), 'Faltan 3 datos del médico: presión, agua y potasio');
});
