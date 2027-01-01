import type { WriteErrorCode } from '../../../integration/health/write-guard.ts';
import type { ProfileError } from './choice-client.ts';
import { note, type Note } from './fill-flow.ts';
import type { LeaveWords } from './FillKeeper.tsx';
import { MAX_DOCTOR, MAX_LABEL, type ChoiceProblem } from './profile-choice-model.ts';

// What the choice of a profile says when a step did not go through. The routes send codes only.

/** The first line of the screen, with or without a form under it, and of the way to it. */
export const ONE_PROFILE = 'Un perfil para Nutrición y Salud.';
export const NO_ACCESS = 'No puedes cambiar el perfil de esta persona.';
export const WHO_MAY = 'Lo puede cambiar quien tiene permiso para administrar su Salud y su Nutrición.';
export const NOTHING_NEW = 'No hay nada nuevo que guardar.';
const NOTHING_CHANGED = 'No se cambió nada.';
/** With an earlier yes that may have saved something, this is not said. */
const unchanged = (isUnsure: boolean): string => (isUnsure ? '' : ` ${NOTHING_CHANGED}`);
/** All that is said of a yes that may have saved something, or a part of it, until a save is confirmed. */
const NOT_KNOWN = 'No se sabe si todo quedó guardado. Míralo después en Perfil.';
const SIGN_IN = 'Entra otra vez y vuelve a esta página.';

const FIELDS: Record<string, ChoiceProblem['field']> = {
  'profile.label': 'label', 'profile.doctor': 'doctor', 'profile.due_date': 'dueDate', timezone: 'timezone', 'profile.kind': 'kind',
};
const WRONG: Record<ChoiceProblem['field'], string> = {
  kind: 'Elige otro perfil.', label: `Escribe cuál es, con ${MAX_LABEL} letras como mucho.`, doctor: `Escríbelo con ${MAX_DOCTOR} letras como mucho.`,
  dueDate: 'Esta fecha no se puede guardar.', timezone: 'Elige la zona horaria.',
};

/** The field that svc-health refused, when it is one of the form. */
export function refusedField({ error, field }: ProfileError): ChoiceProblem | null {
  const own = error === 'INVALID_FIELD' && field !== undefined && Object.hasOwn(FIELDS, field) ? FIELDS[field] : null;
  return own && { field: own, text: WRONG[own] };
}

/** Why there is no review. Nothing is ever changed by asking for one. */
export function draftRefusal(answer: ProfileError, isUnsure: boolean): Note {
  switch (answer.error) {
    case 'ACCESS_DENIED': return note(`${NO_ACCESS}${unchanged(isUnsure)}`, 'BACK');
    case 'SESSION_INVALID': return note(`Tu sesión terminó.${unchanged(isUnsure)} ${SIGN_IN}`, 'SIGN_IN');
    case 'VERSION_CONFLICT': return note('Alguien cambió estos datos mientras tanto. Toca Revisar otra vez.');
    // Both are read for a review and for a yes, and nobody knows here which one it was.
    case 'SERVICE_UNAVAILABLE': return note(`Nutrición o Salud no responden.${unchanged(isUnsure)} Inténtalo de nuevo.`);
    default: return refusedField(answer) ? note(`${unchanged(isUnsure)} Hay un dato que corregir.`.trim()) : note(`Algo falló.${unchanged(isUnsure)} Inténtalo de nuevo.`);
  }
}

/** Refusals that the same yes would only get again. */
const FINAL: readonly WriteErrorCode[] = ['BAD_REQUEST', 'ACCESS_DENIED', 'FORBIDDEN_ORIGIN', 'TOO_LARGE', 'INVALID_FIELD'];
/** What is left to do after a yes that did not go through: the same one again, or another choice. */
export const nextStep = (error: WriteErrorCode): 'AGAIN' | 'CORRECT' => (FINAL.includes(error) ? 'CORRECT' : 'AGAIN');

/** Why a yes did not go through. `isUnsure`: this one or an earlier one may have saved something. */
export function confirmRefusal(answer: ProfileError, isUnsure: boolean): Note {
  const why = answer.error === 'INVALID_FIELD' && answer.field === 'nutrition'
    ? note(`Nutrición no acepta este perfil para esta persona. ${NOTHING_CHANGED}`) : draftRefusal(answer, false);
  return isUnsure ? note(NOT_KNOWN, why.action) : why;
}

/** Over a review that was made again: why the yes to the one before was not enough. */
export function renewed(error: ProfileError['error'], isUnsure: boolean): Note {
  if (isUnsure) return note(NOT_KNOWN);
  const why = error === 'VERSION_CONFLICT' ? 'Alguien cambió los datos mientras tanto. Mira la revisión otra vez.' : 'La revisión caducó. Mírala otra vez.';
  return note(`${NOTHING_CHANGED} ${why}`);
}

/** The question before leaving. */
export const LEAVE: LeaveWords = {
  ENTRIES: { title: '¿Salir sin guardar?', text: 'Lo que elegiste no se ha guardado. Si sales, el perfil no cambia.', leave: 'Salir sin guardar' },
  UNKNOWN: { title: '¿Salir sin saber si se guardó?', text: NOT_KNOWN, leave: 'Salir' },
};
