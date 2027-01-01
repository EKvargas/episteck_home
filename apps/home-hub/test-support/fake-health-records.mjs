/**
 * Care records with other tests, days, appointments and notes, made from the care person of the fixture.
 * What the service decides (alerts, `checked`, open calls, the newest reports) is written out here, never
 * worked out, in the form of the fixture; dates are the ones of its January 2027. For potassium the doctor
 * has a limit of 5,5, so a value over the range of the laboratory and under that limit has no alert.
 */
const CALL = { code: 'CALL_DOCTOR', field: 'POTASSIUM' };
const LATEST = 3;

const range = { ref_low: '3.5', ref_high: '5.1' };
const potassium = (value_text, change = {}) => ({ test: 'POTASSIUM', label: null, value_text, unit: 'mmol/L', ...range, checked: true, ...change });
const sodium = (value_text) => ({ test: 'SODIUM', label: null, value_text, unit: 'mmol/L', ref_low: '135', ref_high: '145', checked: true });
const creatinine = (value_text) => ({ test: 'CREATININE', label: null, value_text, unit: 'mg/dL', ref_low: '0.7', ref_high: '1.3', checked: true });
const other = (label, value_text, change = {}) => ({ test: 'OTHER', label, value_text, unit: null, ref_low: null, ref_high: null, checked: false, ...change });

/** A text of exactly so many letters, whose end is easy to look for. */
const textOf = (length, start = '') => `${`${start}Palabras de ejemplo que se repiten `.repeat(Math.ceil(length / 30)).slice(0, length - 4).trimEnd().padEnd(length - 4, 'e')} fin`;

const withPayload = (record, payload) => ({ ...record, payload: { ...record.payload, ...payload } });

/** The next appointment of the fixture with other questions, in the summary and in its list. */
const visitWith = (care, questions) => {
  const next = withPayload(care.summary.next_appointment, { questions });
  return { next, appointments: { records: care.appointments.records.map((one) => (one.key === next.key ? next : one)) } };
};

/** `count` pills in the list of today, in the moments of the fixture. */
const pillsOf = (care, count, change = () => ({})) => {
  const today = {
    ...care.day,
    doses: Array.from({ length: count }, (_, index) => ({
      ...care.day.doses[index % care.day.doses.length], item_id: `p${index}`, name: `Pastilla ${index + 1}`, ...change(index),
    })),
  };
  return {
    ...care, day: today, summary: { ...care.summary, today },
    days: { ...care.days, days: care.days.days.map((day) => (day.date === today.date ? today : day)) },
  };
};

/** Every list and every text that goes on a printed sheet, as long as the service takes it. */
function longest(care) {
  const long = pillsOf(care, 40, (index) => ({ name: textOf(120, `${index + 1} `), dose: textOf(120) }));
  const [[story], [emergency]] = [care.story.records, care.emergency.records];
  const question = care.questions.records.find(({ payload }) => payload.answer === null);
  const twenty = Array.from({ length: 20 }, (_, index) => textOf(120, `${index + 1} `));
  const ill = (day) => ({ ...day, symptoms: { flags: ['SWELLING', 'DIZZINESS'], text: textOf(1000) } });
  const today = ill(long.day);
  const { next, appointments } = visitWith(care, textOf(4000));
  return {
    ...long, appointments, day: today, summary: { ...long.summary, today, next_appointment: next }, days: { ...long.days, days: long.days.days.map(ill) },
    story: { records: [withPayload(story, { cards: story.payload.cards.map((card) => ({ ...card, title: textOf(80), line: textOf(160) })) })] },
    emergency: {
      records: [withPayload(emergency, {
        conditions: twenty, ask_before: twenty, allergies: textOf(300), sick_day: textOf(600), hospital: textOf(200),
      })],
    },
    questions: {
      records: Array.from({ length: 30 }, (_, index) => ({
        ...withPayload(question, { text: textOf(300, `${index + 1} `), asks: textOf(40) }),
        key: `00000000-0000-4000-8000-0000000003${String(index).padStart(2, '0')}`,
      })),
    },
  };
}

/** Words with more letters than a line of a printed list has, in the lists of both sheets that have one. */
function longWords(care) {
  const word = (length) => 'palabradeejemplo'.repeat(10).slice(0, length);
  const twenty = Array.from({ length: 20 }, (_, index) => word(28 + index));
  const pills = pillsOf(care, 12, (index) => (index % 2 ? { name: word(60 + index), moment: 'NOT_DAILY' } : {}));
  const ill = (day) => ({ ...day, symptoms: { flags: [], text: word(150) } });
  const today = ill(pills.day);
  const { next, appointments } = visitWith(care, word(140));
  return {
    ...pills, appointments, day: today, summary: { ...pills.summary, today, next_appointment: next }, days: { ...pills.days, days: pills.days.days.map(ill) },
    emergency: { records: care.emergency.records.map((one) => withPayload(one, { conditions: twenty, ask_before: twenty })) },
    questions: { records: care.questions.records.map((one) => withPayload(one, { text: word(150) })) },
  };
}

export function careRecords(care) {
  const record = (template, number, payload, alerts) => ({
    ...template, key: `00000000-0000-4000-8000-0000000001${String(number).padStart(2, '0')}`,
    ...(alerts && { alerts }), payload: { ...template.payload, ...payload },
  });
  const report = (number, taken_on, results, alerts = []) => record(care.labs.records[0], number, { taken_on, results }, alerts);
  const withLabs = (records, open = care.summary.open_lab_calls) => ({
    ...care, labs: { records },
    summary: { ...care.summary, latest_labs: records.toReversed().slice(0, LATEST), open_lab_calls: open },
  });
  const callFor = ({ key, payload: { taken_on, results: [{ test, label, value_text, unit }] } }) => (
    { key, taken_on, test, label, value_text, unit }
  );

  const beyond = report(12, '2027-01-14', [
    potassium('5,9'), creatinine('1,1'), other('Prueba x', '0,7', { unit: 'mg/L', ref_high: '0.5', checked: true }), other('Prueba y', 'negativo'),
  ], [CALL, { code: 'ASK_SPECIALIST', field: 'OTHER' }]);
  const many = [
    ...[['2025-12-04', '4,7'], ['2026-02-11', '4,8'], ['2026-04-02', '5,0'], ['2026-05-20', '4,9'], ['2026-07-08', '5,1'], ['2026-09-15', '4,8']]
      .map(([on, value], index) => report(index, on, [potassium(value), creatinine('1,0')])),
    report(6, '2026-11-09', [potassium('5,3'), other('Prueba x', '<0,5', { unit: 'mg/L' })]),
    // One a day.
    ...[['2027-01-08', '5,4'], ['2027-01-09', '5,3'], ['2027-01-11', '5,2'], ['2027-01-12', '5,4'], ['2027-01-13', '5,3']]
      .map(([on, value], index) => report(index + 7, on, [potassium(value)])),
    beyond,
  ];
  // Two reports of one day do not say which came later, so none of them settles the call.
  const oneDay = [
    ...['4,7', '4,8', '4,9', '5,0', '5,1', '5,2', '5,4'].map((value, index) => report(70 + index, '2027-01-12', [potassium(value), sodium('140')])),
    report(77, '2027-01-12', [potassium('5,9'), sodium('140')], [CALL]),
  ];
  const twoDays = Array.from({ length: 12 }, (_, index) => (
    report(80 + index, index < 6 ? '2027-01-12' : '2027-01-13', [potassium(index % 2 === 0 ? '5,0' : '5,1')])
  ));

  const inMilligrams = (value_text) => potassium(value_text, { unit: 'mg/dL', ref_low: null, ref_high: null, checked: false });
  const [visit] = care.appointments.records;
  const [note] = care.notes.records;
  const past = ['2026-08-06', '2026-09-03', '2026-10-01', '2026-11-05', '2026-12-10'];
  const day = (date, change = {}) => ({ ...care.days.days.find((one) => one.date === '2027-01-12'), date, ...change });

  const gaps = {
    ...care.days,
    days: [
      day('2026-12-31'), day('2027-01-03'), day('2027-01-09'),
      day('2027-01-12', {
        bp: [{ moment: 'MORNING', systolic: 162, diastolic: 101, pulse: 70, time: '08:10' }],
        alerts: [{ code: 'CALL_DOCTOR', field: 'bp.MORNING' }],
      }),
      care.days.days.at(-1),
    ],
  };
  const threeCalls = ['5,8', '6,0'].map((value, index) => report(70 + index, '2027-01-11', [potassium(value)], [CALL]));
  const breathless = { symptoms: { flags: ['BREATHLESSNESS'], text: '' }, alerts: [{ code: 'CALL_NOW', field: 'symptoms' }] };

  return {
    // Nothing asks for a call now, but one of the last days did.
    notests: { ...withLabs([], []), days: gaps },
    manytests: withLabs(many, [callFor(beyond)]),
    twounits: withLabs([
      ...care.labs.records.slice(0, 3), report(20, '2027-01-04', [inMilligrams('19')]), report(21, '2027-01-12', [inMilligrams('21')]),
    ], []),
    // The newest one could not be compared with the limit, so the call of the one before stays open.
    unverified: withLabs([...care.labs.records, report(22, '2027-01-14', [potassium('<3,0', { checked: false })])]),
    // Over the range of the laboratory and under the limit of the doctor: nothing to call about, and it settles the call before it.
    between: withLabs([...care.labs.records, report(23, '2027-01-14', [potassium('5,3')])], []),
    // Four newer ones that could not be compared either.
    oldcall: withLabs([
      ...care.labs.records, ...['<3,1', '<3,2', '<3,3', '<3,4'].map((value, index) => report(25 + index, `2027-01-1${index + 2}`, [potassium(value, { checked: false })])),
    ]),
    // Three of one day, so none of them settles another, and two newer ones that could not be compared.
    threecalls: withLabs([
      ...care.labs.records, ...threeCalls,
      ...['<3,1', '<3,2'].map((value, index) => report(72 + index, `2027-01-1${index + 2}`, [potassium(value, { checked: false })])),
    ], [...threeCalls.toReversed().map(callFor), ...care.summary.open_lab_calls]),
    // The newest one was corrected after the explanation was saved, and there is nothing to call about any more.
    corrected: withLabs([
      ...care.labs.records.slice(0, -1),
      { ...withPayload(care.labs.records.at(-1), { results: [potassium('5,3')] }), version: 2, alerts: [], saved_at: '2027-01-15T18:00:00.000000+00:00' },
    ], []),
    nounit: withLabs([report(24, '2027-01-12', [potassium('4,9', { unit: null, checked: false })])], []),
    oneday: withLabs(oneDay, [callFor(oneDay.at(-1))]),
    twodays: withLabs(twoDays, []),
    gaps: { ...care, days: gaps },
    manypills: pillsOf(care, 25),
    longest: longest(care),
    longwords: longWords(care),
    manylines: {
      ...care, emergency: { records: care.emergency.records.map((one) => withPayload(one, { allergies: Array.from({ length: 60 }, (_, index) => `a ${index + 1}`).join('\n') })) },
    },
    // Nothing asks for a call now, but a day of last week did.
    breathlessday: {
      ...withLabs([], []),
      days: { ...care.days, days: care.days.days.map((one) => (one.date === '2027-01-09' ? { ...one, ...breathless } : one)) },
    },
    manyvisits: {
      ...care,
      appointments: {
        records: [
          ...past.map((on, index) => record(visit, 30 + index, { on })),
          record(visit, 40, { on: '2027-01-15', time: '09:00', place: 'Consultorio 2', questions: 'Una pregunta de ejemplo.' }),
          care.appointments.records[1],
          record(visit, 41, { on: '2027-02-17', time: null }),
          record(visit, 42, { on: '2027-01-18', withdrawn: true }),
        ],
      },
      notes: {
        records: [
          ...past.map((on, index) => record(note, 50 + index, { on, text: `Nota ${index + 1} de ejemplo.` })),
          record(note, 60, { on: '2027-01-14', text: `${'Una frase de ejemplo que se repite. '.repeat(14)}Y el final.` }),
          record(note, 61, { on: '2027-01-13', text: 'Una nota retirada.', withdrawn: true }),
        ],
      },
    },
  };
}
