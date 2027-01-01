/**
 * What the fake Health service accepts as a day: the rules of services/health/app/domain/day.py, in the
 * same order, because the first one that fails is the answer. The service holds this file to its own
 * answers, in health-day-cases.json: a rule that changes there fails here.
 */

/** A refused field: its dotted path and a static code, as in the service. */
export class InvalidField extends Error {
  constructor(field, reason) {
    super(reason);
    this.field = field;
    this.reason = reason;
  }
}
const refuse = (field, reason) => { throw new InvalidField(field, reason); };

export const FILL_QUARTERS = { QUARTER: 1, HALF: 2, THREE_QUARTERS: 3, FULL: 4 };
const VOLUME_ML = [0, 10_000];
const MAX_TEXT = 1000;
const MAX_VOIDS = 30;
/** Characters as the service counts them: an emoji is one. */
const lengthOf = (text) => [...text].length;

// --- one value ---

/** An object with only these fields. At the root a field is its own path. */
function record(value, field, names, isRoot = false) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) refuse(field, 'INVALID_TYPE');
  const unknown = names && Object.keys(value).find((name) => !names.includes(name));
  if (unknown !== undefined) refuse(`${isRoot ? '' : `${field}.`}${[...unknown].slice(0, 64).join('')}`, 'UNKNOWN_FIELD');
  return value;
}

function list(value, field, most) {
  if ((value ?? null) === null) return [];
  if (!Array.isArray(value)) refuse(field, 'INVALID_TYPE');
  return value.length > most ? refuse(field, 'TOO_MANY') : value;
}

function whole(value, field, [least, most]) {
  if ((value ?? null) === null) return null;
  if (!Number.isInteger(value)) refuse(field, 'INVALID_TYPE');
  return value < least || value > most ? refuse(field, 'OUT_OF_RANGE') : value;
}

function choice(value, field, choices) {
  if ((value ?? null) === null) refuse(field, 'REQUIRED');
  return choices.includes(value) ? value : refuse(field, 'INVALID_CHOICE');
}

function clockTime(value, field) {
  if ((value ?? null) === null) return null;
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : refuse(field, 'INVALID_TIME');
}

function words(value, field) {
  if ((value ?? null) === null) return '';
  if (typeof value !== 'string') refuse(field, 'INVALID_TYPE');
  if (!value.isWellFormed()) refuse(field, 'INVALID_TEXT');
  return lengthOf(value.trim()) > MAX_TEXT ? refuse(field, 'TOO_LONG') : value.trim();
}

// --- one section ---

function doses(raw) {
  const marked = Object.entries(record(raw, 'doses'));
  if (marked.length > 40) refuse('doses', 'TOO_MANY');
  return Object.fromEntries(marked.map(([id, value]) => {
    if (id === '' || lengthOf(id) > 64) refuse('doses', 'INVALID_ID');
    const dose = record(value, `doses.${id}`, ['state', 'time']);
    return [id, { state: choice(dose.state, `doses.${id}.state`, ['TAKEN', 'SKIPPED']), time: clockTime(dose.time, `doses.${id}.time`) }];
  }));
}

function pressures(raw) {
  const moments = new Set();
  return list(raw, 'bp', 2).map((value, index) => {
    const field = `bp.${index}`;
    const row = record(value, field, ['moment', 'systolic', 'diastolic', 'pulse', 'time']);
    const moment = choice(row.moment, `${field}.moment`, ['MORNING', 'NIGHT']);
    if (moments.has(moment)) refuse(`${field}.moment`, 'DUPLICATE');
    moments.add(moment);
    const systolic = whole(row.systolic, `${field}.systolic`, [50, 300]);
    const diastolic = whole(row.diastolic, `${field}.diastolic`, [20, 200]);
    if (systolic !== null && diastolic !== null && diastolic >= systolic) refuse(`${field}.diastolic`, 'NOT_BELOW_SYSTOLIC');
    return { moment, systolic, diastolic, pulse: whole(row.pulse, `${field}.pulse`, [20, 250]), time: clockTime(row.time, `${field}.time`) };
  });
}

function water(raw) {
  const given = record(raw, 'water', ['opening_ml', 'closing_ml', 'refills_left_ml', 'other_ml', 'other_text']);
  const kept = {
    opening_ml: whole(given.opening_ml, 'water.opening_ml', VOLUME_ML),
    closing_ml: whole(given.closing_ml, 'water.closing_ml', VOLUME_ML),
    refills_left_ml: list(given.refills_left_ml, 'water.refills_left_ml', 10)
      .map((left, index) => whole(left, `water.refills_left_ml.${index}`, VOLUME_ML)),
    other_ml: whole(given.other_ml, 'water.other_ml', VOLUME_ML),
    other_text: words(given.other_text, 'water.other_text'),
  };
  // Only refused when no refill and no unmeasured drink can explain it.
  const canBeExplained = kept.refills_left_ml.length > 0 || (kept.other_text !== '' && kept.other_ml === null);
  if (!canBeExplained && kept.opening_ml !== null && kept.closing_ml !== null
    && kept.opening_ml + (kept.other_ml ?? 0) < kept.closing_ml) refuse('water', 'NEGATIVE_TOTAL');
  return kept;
}

function urine(raw) {
  const given = record(raw, 'urine', ['voids', 'elsewhere']);
  return {
    voids: list(given.voids, 'urine.voids', MAX_VOIDS).map((value, index) => {
      const field = `urine.voids.${index}`;
      const one = record(value, field, ['fill', 'time']);
      return { fill: choice(one.fill, `${field}.fill`, Object.keys(FILL_QUARTERS)), time: clockTime(one.time, `${field}.time`) };
    }),
    elsewhere: whole(given.elsewhere, 'urine.elsewhere', [0, MAX_VOIDS]),
  };
}

const meals = (raw) => Object.fromEntries(
  Object.entries(record(raw, 'meals', ['BREAKFAST', 'LUNCH', 'DINNER', 'OTHER']))
    .filter(([, text]) => text !== null).map(([meal, text]) => [meal, words(text, `meals.${meal}`)]),
);

function symptoms(raw) {
  const given = record(raw, 'symptoms', ['flags', 'text']);
  const flags = list(given.flags, 'symptoms.flags', 10)
    .map((flag, index) => choice(flag, `symptoms.flags.${index}`, ['SWELLING', 'DIZZINESS', 'BREATHLESSNESS', 'NAUSEA']));
  return { flags: [...new Set(flags)], text: words(given.text, 'symptoms.text') };
}

const SECTIONS = {
  doses, bp: pressures, water, urine, meals, symptoms, weight_g: (raw) => whole(raw, 'weight_g', [20_000, 300_000]),
};

/**
 * What the service keeps of a day, or an InvalidField. A section that is absent or null stays absent; in one
 * that is there, what nobody wrote is null, an empty list or empty text.
 */
export function readDay(payload) {
  const day = record(payload, 'day', Object.keys(SECTIONS), true);
  return Object.fromEntries(
    Object.entries(SECTIONS).filter(([name]) => (day[name] ?? null) !== null).map(([name, read]) => [name, read(day[name])]),
  );
}

/** `value` when it is a date of the calendar, written as 2027-01-15. */
export function calendarDate(value, field) {
  const start = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : new Date(NaN);
  return !Number.isNaN(start.getTime()) && start.toISOString().startsWith(value) ? value : refuse(field, 'INVALID_DATE');
}
