import type { DailyMoment, HealthSummary, LabResult, LabTest, Meal, NoDay, PressureReading, Profile, Symptom } from '../../../integration/health/health-contract.ts';
import { longDate, shortDate, weekdayDay } from '../../../integration/nutrition/nutrition-format.ts';

// The words, numbers and links of Salud. Pure: it formats what it is given and calculates nothing.

const NUMBER = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2, useGrouping: 'always' });

export const millilitres = (ml: number): string => `${NUMBER.format(ml)} ml`;
/** With a space that does not break: on a narrow tile the L stood alone on the next line. */
export const litres = (ml: number): string => `${NUMBER.format(ml / 1000)}\u00a0L`;
export const kilos = (grams: number): string => `${NUMBER.format(grams / 1000)} kg`;

/** '08:05' → '8:05', '13:15' → '1:15 p. m.', '18:00' → '6 p. m.'. A morning time needs no mark. */
export function clock(time: string): string {
  const [hour, minute] = time.split(':');
  const hours = Number(hour);
  const twelve = hours % 12 || 12;
  if (hours >= 12) return `${minute === '00' ? twelve : `${twelve}:${minute}`} p. m.`;
  return hours === 0 ? `${twelve}:${minute} a. m.` : `${twelve}:${minute}`;
}

/** '13:15' → 'a la 1:15 p. m.', '08:05' → 'a las 8:05'. */
export const atClock = (time: string): string => `a ${/^(01|13):/.test(time) ? 'la' : 'las'} ${clock(time)}`;

/** A date beside `today`: '13 ene', and '28 dic 2026' when it is of another year or today is not known. */
export const dated = (iso: string, today: string | undefined): string => (
  iso.slice(0, 4) === today?.slice(0, 4) ? shortDate(iso) : longDate(iso)
);

/** 'Mié 13 ene'. */
export const dayName = (iso: string, today: string | undefined): string => (
  `${weekdayDay(iso).split(' ')[0]} ${dated(iso, today)}`
);

/** Why there is nothing to show: in place of a tab, and in an open form over the day that it still has. */
export const NOTHING_READ: Record<NoDay, string> = {
  UNAVAILABLE: 'Salud no responde ahora. Inténtalo de nuevo.',
  INVALID: 'No se pudo leer Salud. Avisa a quien administra Olin en casa.',
  NOT_CONFIGURED: 'Salud solo funciona con datos reales.',
  NOT_SET_UP: 'Salud todavía no está configurada.',
  EMPTY: 'Todavía no hay nada anotado.',
};

/** Where the day form had to give way: nothing is lost yet, and nothing can be saved now. */
export const UNSAVED = 'Lo que anotaste sigue aquí, pero no está guardado.';

export const MOMENT_LABELS: Record<DailyMoment, string> = {
  BREAKFAST: 'Desayuno', MIDDAY: 'Mediodía', LUNCH: 'Almuerzo', EVENING_18: '6 p. m.', DINNER: 'Cena', NIGHT: 'Noche',
};

/** The two readings of pressure of a day. */
export const READING_LABELS: Record<PressureReading['moment'], string> = { MORNING: 'mañana', NIGHT: 'noche' };

export const MEAL_LABELS: Record<Meal, string> = { BREAKFAST: 'desayuno', LUNCH: 'almuerzo', DINNER: 'cena', OTHER: 'algo más' };

export const SYMPTOM_LABELS: Record<Symptom, string> = {
  SWELLING: 'hinchazón', DIZZINESS: 'mareo', BREATHLESSNESS: 'falta de aire', NAUSEA: 'náuseas',
};

const LAB_LABELS: Record<LabTest, string> = {
  POTASSIUM: 'Potasio', CREATININE: 'Creatinina', PHOSPHORUS: 'Fósforo', UREA: 'Urea', HEMOGLOBIN: 'Hemoglobina',
  SODIUM: 'Sodio', CALCIUM: 'Calcio', OTHER: 'Otro examen',
};
export const labLabel = ({ test, label }: Pick<LabResult, 'test' | 'label'>): string => label ?? LAB_LABELS[test];

/** A plain decimal of the service, '5.5', as people here write it: '5,5'. */
export const decimalText = (decimal: string): string => decimal.replace('.', ',');

/** '3,5 a 5,1', 'hasta 5', 'desde 12', or null when neither side is known. */
export function rangeText(low: string | null, high: string | null): string | null {
  if (low !== null && high !== null) return `${decimalText(low)} a ${decimalText(high)}`;
  if (high !== null) return `hasta ${decimalText(high)}`;
  return low === null ? null : `desde ${decimalText(low)}`;
}

const SHORT_LINES = 3;

/** The start of a long text, cut between two words, or null when `text` is short enough to show whole. */
export function shortened(text: string, max: number): string | null {
  const lines = text.split('\n').slice(0, SHORT_LINES).join('\n');
  const start = lines.slice(0, max);
  if (start === text) return null;
  const cut = lines.length > max && /\S/.test(lines[max]) ? start.replace(/\s+\S*$/, '') : start;
  return `${cut.trimEnd()}…`;
}

/** What to take out of a text that is longer than the service takes, or null. Nothing is cut off while somebody writes. */
export function tooLong(text: string, most: number): string | null {
  const over = [...text.trim()].length - most;
  return over > 0 ? `Es muy largo: quita ${over} ${over === 1 ? 'letra' : 'letras'}.` : null;
}

/** One full stop at the end, also after "p. m.". */
export const sentence = (text: string): string => (text.endsWith('.') ? text : `${text}.`);

export const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const MISSING: Record<HealthSummary['missingLimits'][number], string> = { BP: 'presión', WATER: 'agua', POTASSIUM: 'potasio' };

/**
 * One line with what the doctor did not say, or null when nothing is missing. Only svc-health decides what is. The amount of
 * water is among it and nobody knows whether it is a limit, so the line calls none of them one.
 */
export function missingLimits(missing: HealthSummary['missingLimits']): string | null {
  if (missing.length === 0) return null;
  const names = new Intl.ListFormat('es').format(missing.map((one) => MISSING[one]));
  return `${missing.length === 1 ? 'Falta 1 dato' : `Faltan ${missing.length} datos`} del médico: ${names}`;
}

// --- the doctor: the word comes from the profile, never from here ---

const doctorOf = (profile: Pick<Profile, 'doctor'>): string => profile.doctor ?? 'el médico';

/** For a result outside the range of the laboratory only. */
export const askDoctor = (profile: Pick<Profile, 'doctor'>): string => `Consulta este resultado con ${doctorOf(profile)}`;

/** What a call button says: "Llamar al médico". */
export const callDoctor = (profile: Pick<Profile, 'doctor'>): string => (
  `Llamar a ${doctorOf(profile)}`.replace(/^Llamar a el /i, 'Llamar al ')
);

// The rules of `phone` in services/health/app/domain/validate.py. No country starts with 0.
const PHONE = /^(?:\+(?![ .()-]*0))?[\d .()-]+$/;
// "+49 (0)176": people write this 0 and nobody dials it. Any other 0 there does not connect.
const WRITTEN_ZERO = /^((?:\+|[ .()-]*00)[ .()-]*[1-9]\d{0,2}[ .()-]*)\(0\)/;
const DIALED_ZERO = /^(?:\+|[ .()-]*00)[ .()-]*[1-9]\d{0,2}[ .()-]+0[ .()-]*[1-9]/;

/**
 * A tel: link when the whole text is one phone number, else null: nothing is looked for inside a text,
 * which always shows as it was written. `shortest` is 3 for an emergency number.
 */
export function phoneHref(phone: string | null, shortest = 7): string | null {
  const written = phone?.trim() ?? '';
  const number = written.replace(WRITTEN_ZERO, '$1 ');
  const digits = number.replace(/\D/g, '');
  const plus = written.startsWith('+');
  const longest = plus ? 13 : /^00[1-9]/.test(digits) ? 15 : 12;
  if (!PHONE.test(written) || DIALED_ZERO.test(number) || digits.length < shortest || digits.length > longest) return null;
  // An emergency number stands alone: 911, not "911 171".
  if (digits.length < 7 && digits !== written) return null;
  return `tel:${plus ? '+' : ''}${digits}`;
}

/** Who saved a day or a record that somebody saved, as the person who is signed in reads it. */
export function savedBy(view: { savedBy: string | null; savedByName: string | null }, viewerPersonId: string): string {
  if (view.savedBy === viewerPersonId) return 'tú';
  return view.savedByName ?? 'otra persona de la familia';
}

/** The same as one line. */
export function savedLine(view: { savedBy: string | null; savedByName: string | null }, viewerPersonId: string): string {
  const who = savedBy(view, viewerPersonId);
  return who === 'tú' ? 'Lo guardaste tú' : `Lo guardó ${who}`;
}

// --- the tabs of Salud ---

export type SaludView = 'today' | 'days' | 'labs' | 'visits' | 'explanation';
export type Tab = { view: SaludView; label: string; path: string };

const TABS: readonly Tab[] = [
  { view: 'today', label: 'Hoy', path: '/health' },
  { view: 'days', label: 'Días', path: '/health/dias' },
  { view: 'labs', label: 'Exámenes', path: '/health/examenes' },
  { view: 'visits', label: 'Citas', path: '/health/citas' },
];
const EXPLANATION_TAB: Tab = { view: 'explanation', label: 'Entender', path: '/health/entender' };

/** The name of one tab, also for the screen that is under it. */
export const viewLabel = (view: SaludView): string => [...TABS, EXPLANATION_TAB].find((tab) => tab.view === view)!.label;

export function saludTabs(profile: Pick<Profile, 'sections'>): Tab[] {
  return profile.sections.includes('EXPLANATION') ? [...TABS, EXPLANATION_TAB] : [...TABS];
}

/**
 * A Salud path without the basePath. `person` is the value the page's own URL carries, or null;
 * `open` is what the link opens there: a day, a week, a test.
 */
export function saludPath(path: string, person: string | null, open: Record<string, string> = {}): string {
  const query = new URLSearchParams({ ...(person ? { person } : {}), ...open }).toString();
  return query ? `${path}?${query}` : path;
}

/** The sheets to print. */
export type SheetName = 'tarjetas' | 'urgencias' | 'medico';
export const printPath = (hoja: SheetName, person: string | null): string => saludPath('/health/imprimir', person, { hoja });

export const PROFILE_PATH = '/health/perfil';
/** Where whoever may choose the profile does it, or null. Until somebody has, there are no settings and no "today". */
export const setUpHref = ({ mayManage }: { mayManage: boolean }, person: string | null): string | null => (
  mayManage ? saludPath(PROFILE_PATH, person) : null
);
