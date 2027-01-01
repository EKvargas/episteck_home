import type { DoseRow, Emergency, HealthRecord, HealthSummary } from '../../../integration/health/health-contract.ts';
import type { DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { dated, MOMENT_LABELS } from './health-format.ts';
import { labTiles, otherTests, PLAIN_ASK } from './labs-model.ts';
import { lastTaken, type StatusWord } from './today-model.ts';

// The sheet that a stranger reads in a hurry. Pure. An unknown fact is there and says so: whoever reads it could take
// its absence for "none". What the doctor wrote is whole and in its own words, and nothing says whose word a fact is.

/** `isKnown` false: nobody wrote it down, or it could not be read, and `lines` says which. `gap`: what stays unknown beside known lines. */
export type Fact = { title: string; lines: string[]; isKnown: boolean; gap?: string };
export type PillRow = { name: string; dose: string; when: string };
export type TestRow = {
  title: string; value: string; on: string;
  /** About this result, which is the newest one. */
  word: StatusWord | null;
  /** An older one that still asks for a call. */
  open: StatusWord | null;
};
/** `problem` says why there are no rows, or that some may be missing. */
export type Rows<Row> = { rows: Row[]; problem: string | null };

export type EmergencyModel = {
  /** Of the person, or that it could not be read. */
  name: string;
  /** What is asked for first. */
  facts: Fact[];
  /** What the doctor wrote for these cases. */
  care: Fact[];
  pills: Rows<PillRow>;
  tests: Rows<TestRow>;
  /** Who wrote the facts down and when, for all of them together; null when there is not one. */
  signed: string | null;
  /** False when the facts could not be read. */
  isRead: boolean;
};

const ARMS: Record<NonNullable<Emergency['protectedArm']>, string> = { LEFT: 'Izquierdo', RIGHT: 'Derecho' };
/** Kept free, as the service says it: without needles and without a pressure cuff. */
const ARM_TITLE = 'Brazo sin agujas ni tensiómetro';
const CONDITIONS = 'Enfermedades';
const NOT_WRITTEN = 'No está anotado';
export const NO_NAME = 'No se pudo leer el nombre';

/** The pills of the list as it is today, or only some of them. */
export const pillsOf = ({ today }: HealthSummary, isWanted: (dose: DoseRow) => boolean = () => true): PillRow[] => (
  (today?.doses ?? []).filter((dose) => !dose.stopped && isWanted(dose)).map((dose) => ({
    name: dose.name, dose: dose.dose,
    when: dose.moment === 'NOT_DAILY' ? `No es diaria, ${lastTaken(dose, today!.date)}` : MOMENT_LABELS[dose.moment],
  }))
);

function pillRows(summary: HealthSummary): Rows<PillRow> {
  // Without settings the service cannot say what the list of today is, and there may be pills.
  if (!summary.today) return { rows: [], problem: 'No se puede saber qué pastillas toma: falta elegir el perfil en Olin. Pregunta a la familia.' };
  const rows = pillsOf(summary);
  return { rows, problem: rows.length === 0 ? 'No hay pastillas anotadas: pregunta a la familia.' : null };
}

function testRows(summary: HealthSummary, labs: DataEnvelope<HealthRecord<'LAB'>[]>): Rows<TestRow> {
  const isRead = labs.delivery === 'READY' && labs.data !== undefined;
  const reports = isRead ? labs.data! : summary.latestLabs;
  const today = summary.today?.date;
  const rows = [
    ...labTiles(reports, summary, PLAIN_ASK).filter((tile) => tile.test !== 'OTHER')
      .map(({ title, value, unit, on, word, open }): TestRow => ({
        title, value: `${value} ${unit}`, on, word, open: open ? { tone: 'urgent', text: open } : null,
      })),
    ...otherTests(reports, summary, PLAIN_ASK).map(({ name, points }): TestRow => {
      const { text, otherUnit, on, word } = points.at(-1)!;
      return { title: name, value: [text, otherUnit].filter(Boolean).join(' '), on: dated(on, today), word, open: null };
    }),
  ];
  if (isRead) return { rows, problem: rows.length === 0 ? 'No hay exámenes anotados.' : null };
  return {
    rows, problem: rows.length === 0 ? 'No se pudieron leer los exámenes.' : 'No se pudieron leer todos los exámenes: puede faltar alguno.',
  };
}

/** `name` is of the person the sheet is about, or null when nobody could read it. */
export function emergencyModel(
  summary: HealthSummary, emergency: DataEnvelope<HealthRecord<'EMERGENCY'>[]>, labs: DataEnvelope<HealthRecord<'LAB'>[]>, name: string | null,
): EmergencyModel {
  const isRead = emergency.delivery === 'READY' && emergency.data !== undefined;
  const sheet = emergency.data?.at(-1)?.payload;
  const fact = (title: string, lines: string[] | null | undefined, unknown = NOT_WRITTEN, unread = 'pregunta a la familia'): Fact => (
    lines?.length ? { title, lines, isKnown: true } : { title, lines: [isRead ? unknown : `No se pudo leer: ${unread}`], isKnown: false }
  );
  const one = (value: string | null | undefined): string[] | null => (value ? [value] : null);
  const written = [
    fact('Alergias', one(sheet?.allergies), `${NOT_WRITTEN}: pregunta a la familia`),
    fact(ARM_TITLE, one(sheet?.protectedArm && ARMS[sheet.protectedArm]), 'Pregunta qué brazo', 'pregunta qué brazo'),
    fact(CONDITIONS, sheet?.conditions),
    fact('Hospital', one(sheet?.hospital)),
  ];
  const care = [fact('Preguntar antes de dar', sheet?.askBefore), fact('En un día de enfermedad', one(sheet?.sickDay))];
  // Without a fact the signature would be for "nobody knows".
  const isAnyKnown = [...written, ...care].some(({ isKnown }) => isKnown);
  // What the profile names is better than a gap, but whoever chose it was not asked for all of them.
  const { label } = summary.profile;
  const facts = written.map((one): Fact => (one.title !== CONDITIONS || one.isKnown || !isRead || !label ? one : (
    { title: CONDITIONS, lines: [`${label}, según el perfil`], isKnown: true, gap: 'Otras: no está anotado' }
  )));
  return {
    name: name?.trim() || NO_NAME, facts, care,
    pills: pillRows(summary),
    tests: testRows(summary, labs),
    signed: sheet && isAnyKnown ? `Anotado el ${dated(sheet.setOn, summary.today?.date)} por ${sheet.setBy}` : null,
    isRead,
  };
}
