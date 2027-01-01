import { CARE_SECTIONS, type CareSection, type SavedProfile } from '../../../integration/health/health-contract.ts';
import type { Mode, ProfileRead } from '../../../integration/nutrition/profile-contract.ts';
import { longDate, spanishList } from '../../../integration/nutrition/nutrition-format.ts';
import { nutritionMode, profilesDisagree, type NutritionState, type ProfileKind } from '../../../integration/person/profile-kinds.ts';
import { tooLong } from './health-format.ts';

// Which profile a person has, in Nutrición and in Salud: what the screen offers, what it sends, and what a yes changes.

/** What the server read. `saved` is null until somebody chose a profile. */
export type ChoiceFacts = {
  saved: SavedProfile | null;
  /** Without settings the time zone is asked too: it says when a day begins. */
  hasSettings: boolean;
  nutrition: NutritionState;
};

export type Choice = {
  /** Null while nothing is chosen: the two areas do not agree, and nobody can say which one is right. */
  kind: ProfileKind | null;
  label: string;
  doctor: string;
  dueDate: string;
  sections: CareSection[];
  timezone: string;
};
export type ChosenProfile = Pick<SavedProfile, 'label' | 'doctor' | 'dueDate' | 'sections'> & { kind: ProfileKind; timezone?: string };

export const KINDS: Record<ProfileKind, { label: string; about: string }> = {
  STANDARD: { label: 'Estándar', about: 'Metas calculadas para su edad y peso.' },
  PREGNANCY: { label: 'Embarazo', about: 'Metas del embarazo, según la semana.' },
  CARE: { label: 'Con una enfermedad', about: 'Las metas las pone el médico.' },
};
const KIND_OF: Record<Mode, ProfileKind> = { GENERAL: 'STANDARD', PREGNANCY: 'PREGNANCY', DOCTOR: 'CARE' };

export const SECTIONS: Record<CareSection, { label: string; about: string }> = {
  WATER: { label: 'Agua', about: 'Cuánto toma en el día.' },
  URINE: { label: 'Orina', about: 'Cuánto orina en el día.' },
  MEALS: { label: 'Comidas', about: 'Qué come en cada comida.' },
  LIMITS: { label: 'Límites del médico', about: 'Cuándo hay que llamar, y qué dato del médico falta.' },
  EXPLANATION: { label: 'Entender', about: 'Una pestaña que explica lo que pasó.' },
};

export const MAX_LABEL = 60;
export const MAX_DOCTOR = 40;

const inOrder = (sections: readonly CareSection[]): CareSection[] => CARE_SECTIONS.filter((one) => sections.includes(one));
const nameOf = (sections: readonly CareSection[]): string => (
  sections.length === 0 ? 'lo básico' : spanishList(inOrder(sections).map((one) => SECTIONS[one].label))
);

/** "Todo", or how many of them. */
export function sectionsWord(sections: readonly CareSection[]): string {
  if (sections.length === CARE_SECTIONS.length) return 'Todo';
  return sections.length === 0 ? 'Lo básico' : `${sections.length} de ${CARE_SECTIONS.length}`;
}

export const toggled = (sections: readonly CareSection[], one: CareSection): CareSection[] => (
  sections.includes(one) ? sections.filter((section) => section !== one) : inOrder([...sections, one])
);

/**
 * What the two areas say when they do not say the same, or null. Without settings nobody chose in Salud yet, which is
 * no other profile. With settings but no profile in them, svc-health treats the person as standard.
 */
export function disagreement({ saved, hasSettings, nutrition }: ChoiceFacts): string | null {
  const health = { kind: saved?.kind ?? 'STANDARD', dueDate: saved?.dueDate ?? null } as const;
  if (!hasSettings || !profilesDisagree(health, nutrition)) return null;
  const said = (kind: ProfileKind, dueDate: string | null) => `${KINDS[kind].label}${dueDate ? `, ${longDate(dueDate)}` : ''}`;
  return `Nutrición: ${said(KIND_OF[nutrition.mode], nutrition.dueDate)}. Salud: ${said(health.kind, health.dueDate)}.`;
}

/** What the read of Nutrición says. Somebody without a profile there is counted as standard. */
export function nutritionFacts(read: ProfileRead): NutritionState {
  if (read.presence === 'ABSENT') return { mode: 'GENERAL', dueDate: null, hasGoal: false, hasEarlierWeight: false };
  const { mode, dueDate, inputs } = read.profile;
  return { mode, dueDate, hasGoal: inputs.goal !== null, hasEarlierWeight: inputs.prePregnancyWeightKg !== null };
}

/**
 * The form as it opens: what is set now, in Nutrición where nobody chose in Salud yet. An illness starts with everything
 * there is to note. With two dates none is filled in: a person says which one is right.
 */
export function startChoice(facts: ChoiceFacts): Choice {
  const { saved, nutrition, hasSettings } = facts;
  const isApart = disagreement(facts) !== null;
  const dates = new Set([saved?.dueDate, nutrition.dueDate].filter((date) => date != null));
  return {
    kind: isApart ? null : hasSettings ? saved?.kind ?? 'STANDARD' : KIND_OF[nutrition.mode],
    label: saved?.label ?? '',
    doctor: saved?.doctor ?? '',
    dueDate: dates.size === 1 ? [...dates][0]! : '',
    sections: saved?.kind === 'CARE' ? saved.sections : [...CARE_SECTIONS],
    timezone: '',
  };
}

/** Has somebody changed the form? `opened` is how it opened. */
export const isChanged = (choice: Choice, opened: Choice): boolean => (
  (Object.keys(opened) as (keyof Choice)[]).some((name) => JSON.stringify(choice[name]) !== JSON.stringify(opened[name]))
);

export type ChoiceProblem = { field: 'kind' | 'label' | 'doctor' | 'dueDate' | 'timezone'; text: string };

/** The first thing that is missing, from the top. */
export function problemOf(choice: Choice, { hasSettings }: Pick<ChoiceFacts, 'hasSettings'>): ChoiceProblem | null {
  if (choice.kind === null) return { field: 'kind', text: 'Elige un perfil.' };
  if (choice.kind === 'CARE' && choice.label.trim() === '') return { field: 'label', text: 'Escribe cuál es.' };
  for (const [field, most] of [['label', MAX_LABEL], ['doctor', MAX_DOCTOR]] as const) {
    const text = choice.kind === 'CARE' ? tooLong(choice[field], most) : null;
    if (text !== null) return { field, text };
  }
  if (choice.kind === 'PREGNANCY' && choice.dueDate === '') return { field: 'dueDate', text: 'Falta la fecha prevista de parto.' };
  if (!hasSettings && choice.timezone === '') return { field: 'timezone', text: 'Elige la zona horaria.' };
  return null;
}

const orNull = (text: string): string | null => text.trim() || null;

/**
 * What goes to the Hub. The form shows only what belongs to the kind, so what is saved and not shown stays with the same
 * kind and goes with another one; the review names it. A pregnancy starts with the tab that explains.
 */
export function profileOf(choice: Choice & { kind: ProfileKind }, { saved, hasSettings }: Pick<ChoiceFacts, 'saved' | 'hasSettings'>): ChosenProfile {
  const { kind } = choice;
  const same = saved?.kind === kind ? saved : null;
  return {
    kind,
    label: kind === 'CARE' ? orNull(choice.label) : null,
    doctor: kind === 'CARE' ? orNull(choice.doctor) : same?.doctor ?? null,
    dueDate: kind === 'PREGNANCY' ? choice.dueDate : null,
    sections: kind === 'CARE' ? choice.sections : kind === 'PREGNANCY' ? same?.sections ?? ['EXPLANATION'] : [],
    ...(!hasSettings && { timezone: choice.timezone }),
  };
}

// --- what a yes changes, in the words of the review ---

export type ReviewLine = { what: string; value: string; before: string | null };
export type ChoiceReview = { nutrition: string[]; health: ReviewLine[]; keeps: string | null };

const NEW_MODE: Record<Mode, string> = {
  GENERAL: 'Se calculan metas para su edad y peso.',
  PREGNANCY: 'Se calculan metas del embarazo, según la semana.',
  DOCTOR: 'Ya no se calculan metas. Las pone el médico.',
};

function nutritionLines(now: NutritionState, after: SavedProfile): string[] {
  const mode = nutritionMode(after.kind);
  const isNewDate = after.dueDate !== null && after.dueDate !== now.dueDate;
  return [
    ...(mode !== now.mode ? [NEW_MODE[mode]] : []),
    ...(isNewDate ? [`Fecha prevista de parto: ${longDate(after.dueDate!)}.`] : []),
    // Nutrition clears all three with the mode they belong to.
    ...(now.dueDate !== null && after.dueDate === null ? ['Se borra la fecha prevista de parto.'] : []),
    ...(mode !== now.mode && now.hasGoal && mode !== 'GENERAL' ? ['Se borra el objetivo que tenía elegido.'] : []),
    ...(mode !== now.mode && now.hasEarlierWeight && mode !== 'PREGNANCY' ? ['Se borra el peso de antes del embarazo.'] : []),
  ];
}

function healthLines(before: SavedProfile | null, after: SavedProfile, timezone: string | undefined): ReviewLine[] {
  const old = before ?? { kind: 'STANDARD', label: null, doctor: null, dueDate: null, sections: [] };
  const line = (what: string, was: string | null, is: string | null): ReviewLine[] => (
    was === is ? [] : [{ what, value: is ?? 'se quita', before: was }]
  );
  const isFirst = timezone !== undefined;
  return [
    ...line('Perfil', isFirst ? null : KINDS[old.kind].label, KINDS[after.kind].label),
    ...line('¿Cuál?', old.label, after.label),
    ...line('Médico', old.doctor, after.doctor),
    ...line('Fecha prevista', old.dueDate && longDate(old.dueDate), after.dueDate && longDate(after.dueDate)),
    ...line('Se anota', isFirst ? null : nameOf(old.sections), nameOf(after.sections)),
    ...line('Zona horaria', null, timezone ? zoneName(timezone) : null),
  ];
}

/** Everything here comes with the draft: what both areas had when it was made, and not when the page was read. */
export function reviewOf(
  { nutrition, before, after }: { nutrition: NutritionState; before: SavedProfile | null; after: SavedProfile }, timezone: string | undefined,
): ChoiceReview {
  const isLess = (before?.sections ?? []).some((section) => !after.sections.includes(section));
  return {
    nutrition: nutritionLines(nutrition, after),
    health: healthLines(before, after, timezone),
    keeps: isLess ? 'Lo que ya está anotado no se borra.' : null,
  };
}

export const isNothing = ({ nutrition, health }: ChoiceReview): boolean => nutrition.length === 0 && health.length === 0;

/** For somebody who may only look: what is set, without a form. Null while nobody chose. */
export function profileFacts(saved: SavedProfile | null): { title: string; about: string; lines: { what: string; value: string }[] } | null {
  if (!saved) return null;
  const { label, about } = KINDS[saved.kind];
  return {
    title: label,
    about,
    lines: [
      ...(saved.label ? [{ what: '¿Cuál?', value: saved.label }] : []),
      ...(saved.doctor ? [{ what: 'Médico', value: saved.doctor }] : []),
      ...(saved.dueDate ? [{ what: 'Fecha prevista', value: longDate(saved.dueDate) }] : []),
      ...(saved.kind === 'CARE' ? [{ what: 'Se anota', value: nameOf(saved.sections) }] : []),
    ],
  };
}

// --- the time zone ---

/** 'America/Bogota' → 'America, Bogota'. */
export const zoneName = (zone: string): string => zone.replace(/\//g, ', ').replace(/_/g, ' ');
