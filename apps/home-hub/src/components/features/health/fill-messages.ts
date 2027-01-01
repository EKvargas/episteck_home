import type { DayView, NoDay } from '../../../integration/health/health-contract.ts';
import type { WriteError, WriteErrorCode } from '../../../integration/health/write-guard.ts';
import { shortDate } from '../../../integration/nutrition/nutrition-format.ts';
import { UNEXPLAINED_WATER } from './fill-drinks.ts';
import type { FillState, FillTabId } from './fill-model.ts';
import { capitalized, clock, dated, dayName, MEAL_LABELS, NOTHING_READ, savedBy } from './health-format.ts';
import { bySeverity, dayAlerts, daysBefore, localClock, type AlertFacts, type UrgentAlert } from './today-model.ts';

// What the day form says besides its fields: which day it is, a warning that cannot wait, and why a day was not saved,
// or that nobody knows whether it was. Pure. It never says "no se guardó" about a yes that had no answer, and never
// shows a code of the service.

/** 'Hoy, 15 ene', 'Ayer, 14 ene', 'Mié 13 ene'. `today` is the date where the person lives. */
export function dayLabel(date: string, today: string): string {
  const word = date === today ? 'Hoy' : date === daysBefore(today, 1) ? 'Ayer' : null;
  return word ? `${word}, ${shortDate(date)}` : dayName(date, today);
}

/**
 * As soon as "Falta de aire" is marked, by the rules of every other warning; it waits for no answer and no saving.
 * `isOnTab`: the tab of the symptoms is open. The others only show a new mark: a saved one has its warning on Hoy.
 */
export function breathlessAlerts(
  { view, start, now: { symptoms }, timezone }: FillState, facts: AlertFacts, now: Date, isOnTab = true,
): UrgentAlert[] {
  const isMarked = (flags: readonly string[]) => flags.includes('BREATHLESSNESS');
  if (!isMarked(symptoms.flags) || (!isOnTab && isMarked(start.symptoms.flags))) return [];
  const today = { date: localClock(now, timezone).date };
  return dayAlerts({ ...facts, today }, { ...view, alerts: [{ code: 'CALL_NOW', field: 'symptoms' }] });
}

/** Lists of warnings as one, each warning once and the most serious first: the first one decides which calls are offered. */
export const joinAlerts = (...lists: UrgentAlert[][]): UrgentAlert[] => (
  lists.flat().toSorted(bySeverity).filter((alert, index, all) => all.findIndex(({ text }) => text === alert.text) === index)
);

/**
 * The warnings of what is only listed: what somebody had entered each time that another one saved the day first. A
 * "Falta de aire" there was never saved, so it warns on every tab and on the review, like a new one.
 */
export const listedAlerts = (earlier: FillState[], facts: AlertFacts, now: Date): UrgentAlert[] => (
  joinAlerts(...earlier.map((state) => breathlessAlerts(state, facts, now, false)))
);

/** The warnings of the open form, with what is listed above it. */
export function formAlerts(fill: FillState, earlier: FillState[], facts: AlertFacts, now: Date, isOnTab: boolean): UrgentAlert[] {
  const own = breathlessAlerts(fill, facts, now, isOnTab);
  return own.length > 0 ? own : listedAlerts(earlier, facts, now);
}

/** After a read that failed: the words of every tab, and what that means for the pills on the screen. */
export const unreadText = (why: NoDay): string => `${NOTHING_READ[why]} Puede faltar algo que otra persona marcó.`;

type Saved = Pick<DayView, 'savedBy' | 'savedByName' | 'savedAt'>;

/** Who saved the day last, and when; null when nobody did. It says nothing about who gave a pill: a record does not know. */
export function lastSaved(view: Saved, viewerId: string, now: Date, timeZone: string): string | null {
  if (view.savedBy === null || view.savedAt === null) return null;
  const at = localClock(new Date(view.savedAt), timeZone);
  const today = localClock(now, timeZone).date;
  return `Último en guardar: ${savedBy(view, viewerId)}, ${at.date === today ? '' : `${dated(at.date, today)}, `}${clock(at.time)}`;
}

const MINUTE_MS = 60_000;
const many = (count: number, one: string): string => `hace ${count} ${one}${count === 1 ? '' : 's'}`;

export function agoWords(instant: string, now: Date, timeZone: string): string {
  const minutes = Math.floor((now.getTime() - Date.parse(instant)) / MINUTE_MS);
  if (minutes < 1) return 'hace un momento';
  if (minutes < 60) return many(minutes, 'minuto');
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? many(hours, 'hora') : `el ${shortDate(localClock(new Date(instant), timeZone).date)}`;
}

/** Somebody saved the day after the form was opened. `view` is the day as it is now. */
export function conflictText(view: Saved, viewerId: string, now: Date, timeZone: string): string {
  if (view.savedBy === null || view.savedAt === null) return 'Alguien guardó este día mientras lo llenabas. No se guardó nada tuyo todavía.';
  const when = agoWords(view.savedAt, now, timeZone);
  const who = savedBy(view, viewerId);
  return who === 'tú'
    ? `Guardaste este día en otro sitio ${when}. No se guardó nada de esta pantalla todavía.`
    : `${capitalized(who)} guardó este día ${when}. No se guardó nada tuyo todavía.`;
}

// --- a field the service refused ---

/** `tab` and `field` are null when the form has no place for it. */
export type RefusedField = { tab: FillTabId | null; field: string | null; text: string };

const WATER_FIELDS: Record<string, string> = {
  opening_ml: 'opening', closing_ml: 'closing', refills_left_ml: 'refills', other_ml: 'other', other_text: 'otherText',
};
const PRESSURE_FIELDS = ['systolic', 'diastolic', 'pulse'];
const NOT_TAKEN = 'Este dato no se aceptó';
const TOO_LONG = `${NOT_TAKEN}: el texto es muy largo.`;
const LOOK_AGAIN = `${NOT_TAKEN}. Revísalo y vuelve a intentarlo.`;

/** Which entry of the form `error.field` is. `payload` is what was sent: a pressure is named there by its place. */
export function refusedField({ field = '', reason }: WriteError, payload: object, symptomsTab: 'MEALS' | 'SYMPTOMS'): RefusedField {
  const [section, name, index] = field.split('.');
  const say = (tab: FillTabId | null, own: string | null, text: string): RefusedField => (
    { tab, field: own, text: reason === 'TOO_LONG' ? TOO_LONG : text }
  );
  switch (section) {
    case 'doses':
      return say('PILLS', null, reason === 'UNKNOWN_ITEM'
        ? 'La lista de pastillas cambió. Abre el día otra vez para ver la nueva.' : 'Una marca de las pastillas no se aceptó. Revísalas.');
    case 'water':
      if (reason === 'NEGATIVE_TOTAL') return say('WATER', 'water.closing', UNEXPLAINED_WATER);
      return say(
        'WATER', WATER_FIELDS[name] ? ['water', WATER_FIELDS[name], index].filter((part) => part !== undefined).join('.') : null,
        reason === 'OUT_OF_RANGE' ? `${NOT_TAKEN}: va de 0 a 10000 ml.` : LOOK_AGAIN,
      );
    case 'urine':
      return say('URINE', null, reason === 'TOO_MANY' ? 'Son demasiadas veces para un día. Revísalas.' : LOOK_AGAIN);
    case 'bp': {
      const { bp } = payload as { bp?: { moment?: string }[] };
      const moment = bp?.[Number(name)]?.moment;
      const own = moment && PRESSURE_FIELDS.includes(index) ? `bp.${moment}.${index}` : null;
      return say('PRESSURE', own, reason === 'NOT_BELOW_SYSTOLIC' ? 'La baja tiene que ser menor que la alta.' : LOOK_AGAIN);
    }
    case 'weight_g':
      return say('PRESSURE', 'weight', reason === 'OUT_OF_RANGE' ? 'El peso va de 20 a 300 kg.' : LOOK_AGAIN);
    case 'meals':
      return say('MEALS', Object.hasOwn(MEAL_LABELS, name) ? `meals.${name}` : null, LOOK_AGAIN);
    case 'symptoms':
      return say(symptomsTab, name === 'text' ? 'symptoms.text' : null, LOOK_AGAIN);
    case 'key':
      return say(null, null, reason === 'IN_FUTURE' ? 'Ese día todavía no ha empezado donde vive esta persona.' : LOOK_AGAIN);
    default:
      return say(null, null, 'Un dato del día no se aceptó. Avisa a quien administra Olin en casa.');
  }
}

// --- everything else that went wrong ---

const KEPT = 'No se guardó nada, y lo que anotaste sigue aquí.';
const SIGN_IN = 'Entra en otra pestaña, vuelve a esta y toca el mismo botón.';

/**
 * `isUnknown`: an earlier yes to this draft had no answer, so it may be saved already.
 * A conflict, an expired draft and a refused field have their own way on.
 */
export function refusalText(
  step: 'draft' | 'confirm', error: WriteErrorCode,
  { name, isOwn, isUnknown, what = 'el día' }: { name: string; isOwn: boolean; isUnknown: boolean; what?: 'el día' | 'la pregunta' },
): string {
  if (step === 'confirm' && (error === 'SERVICE_UNAVAILABLE' || isUnknown)) {
    return error === 'SESSION_INVALID'
      ? `Tu sesión terminó y no se sabe si ${what} se guardó. ${SIGN_IN}`
      : `No llegó respuesta: no se sabe si ${what} se guardó. Toca Reintentar. No se guarda dos veces.`;
  }
  switch (error) {
    case 'ACCESS_DENIED': return `Solo puedes ver ${isOwn ? 'estos datos' : `los datos de ${name}`}. No se guardó nada.`;
    case 'SESSION_INVALID': return `Tu sesión terminó. ${KEPT} ${SIGN_IN}`;
    case 'SERVICE_UNAVAILABLE': return `Salud no responde. ${KEPT} Inténtalo de nuevo.`;
    default: return `Algo falló. ${KEPT} Inténtalo de nuevo.`;
  }
}
