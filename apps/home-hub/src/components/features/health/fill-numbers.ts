// The numbers somebody types into the day form. Pure. The ranges are the ones of services/health/app/domain/day.py,
// said before anything is sent. A text that could mean two numbers is refused, never guessed.

/** Null is a blank field: nothing was noted, which is never 0. */
export type ReadNumber = { value: number } | { error: string } | null;

const WHOLE = /^\d{1,9}$/;
/** Three digits after a sign may be thousands: "70.500". */
const KILOS = /^\d{1,9}(?:[.,]\d{1,2})?$/;

type Whole = { from: number; to: number; range: string; form: string };

function readWhole(text: string, { from, to, range, form }: Whole): ReadNumber {
  const written = text.trim();
  if (written === '') return null;
  if (!WHOLE.test(written)) return { error: form };
  const value = Number(written);
  return value < from || value > to ? { error: range } : { value };
}

const DIGITS_ONLY = 'Escribe solo números, sin puntos ni comas.';

export const readMl = (text: string): ReadNumber => readWhole(text, {
  from: 0, to: 10_000, range: 'Va de 0 a 10000 ml.', form: 'Escribe los ml solo con números, sin puntos ni comas.',
});
export const readSystolic = (text: string): ReadNumber => readWhole(text, {
  from: 50, to: 300, range: 'La alta va de 50 a 300.', form: DIGITS_ONLY,
});
export const readDiastolic = (text: string): ReadNumber => readWhole(text, {
  from: 20, to: 200, range: 'La baja va de 20 a 200.', form: DIGITS_ONLY,
});
export const readPulse = (text: string): ReadNumber => readWhole(text, {
  from: 20, to: 250, range: 'El pulso va de 20 a 250.', form: DIGITS_ONLY,
});

export type PressureEntry = { systolic: string; diastolic: string; pulse: string };

export function readPressure(entry: PressureEntry): Record<keyof PressureEntry, ReadNumber> {
  const systolic = readSystolic(entry.systolic);
  const diastolic = readDiastolic(entry.diastolic);
  const isUpsideDown = systolic && diastolic && 'value' in systolic && 'value' in diastolic && diastolic.value >= systolic.value;
  return {
    systolic,
    diastolic: isUpsideDown ? { error: 'La baja tiene que ser menor que la alta.' } : diastolic,
    pulse: readPulse(entry.pulse),
  };
}

const LEAST_GRAMS = 20_000;
const MOST_GRAMS = 300_000;

/** Kilos as people write them, "70,5" or "70.5", in whole grams. */
export function readGrams(text: string): ReadNumber {
  const written = text.trim();
  if (written === '') return null;
  if (!KILOS.test(written)) return { error: 'Escribe el peso en kg: solo números, y como mucho una coma y dos decimales.' };
  const value = Math.round(Number(written.replace(',', '.')) * 1000);
  if (value >= LEAST_GRAMS && value <= MOST_GRAMS) return { value };
  const isWithoutSign = value > MOST_GRAMS && WHOLE.test(written);
  return { error: `El peso va de 20 a 300 kg.${isWithoutSign ? ' ¿Falta la coma?' : ''}` };
}

/** Saved grams in the field, every digit of them. */
export const gramsText = (grams: number): string => String(grams / 1000).replace('.', ',');
