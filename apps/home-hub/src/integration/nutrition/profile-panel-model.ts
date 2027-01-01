import type { DataEnvelope } from '../state/DataEnvelope.ts';
import { isSafeUIErrorCode, type SafeUIErrorCode } from '../state/SafeUIErrorCode.ts';
import type { NutritionProfile, ProfileRead } from './profile-contract.ts';
import { panelError } from '../../components/features/nutrition/panel-error.ts';
import { notCalculated } from './doctor-goals.ts';
import {
  fieldLabel, longDate, measurement, nutrientLabel, shortDate, targetValue,
} from './nutrition-format.ts';

export type ProfilePanelModel =
  | { kind: 'LOADING' | 'ABSENT' | 'DENIED' | 'UNAVAILABLE' | 'INVALID'; subjectName: string | null }
  | { kind: 'SESSION' }
  | { kind: 'NOT_CONFIGURED' }
  | {
      kind: 'PROFILE';
      subjectName: string | null;
      dueDate: string | null;
      /** Set when the doctor sets the goals: what Olin does not calculate. */
      doctor: string | null;
      /** False while there is a profile to complete; with the doctor's goals there never is. */
      onboarded: boolean;
      basics: { label: string; value: string }[];
      food: { label: string; chips: string[] }[];
      targets: { label: string; value: string; source: string }[];
      targetsSince: string;
      missing: string[];
      note: string | null;
      history: string[];
    };

type Profile = Extract<ProfilePanelModel, { kind: 'PROFILE' }>;
type Row = { label: string; value: string };

const MISSING = 'falta';
// The words only: the activity coefficient behind each level stays in the profile, not on screen.
const PAL_LABELS = new Map<number, string>([
  [1.4, 'Sobre todo sentado, poca actividad'],
  [1.6, 'Sentado, con algo de caminar o estar de pie'],
  [1.8, 'Sobre todo de pie o caminando'],
  [2.0, 'Trabajo físico intenso'],
]);
const GOAL_LABELS = { MAINTAIN: 'Mantener', LOSE_FAT: 'Perder grasa', BUILD_MUSCLE: 'Ganar músculo', PERFORMANCE: 'Rendimiento' } as const;
const NUTRIENT_ORDER = [
  'energy_kcal', 'protein_g', 'fat_g', 'carb_g', 'fiber_g', 'free_sugars_g', 'calcium_mg', 'iron_mg', 'folate_ug',
  'vitamin_b12_ug', 'vitamin_d_ug', 'iodine_ug', 'zinc_mg', 'selenium_ug', 'choline_mg', 'dha_g',
];
const GENERAL_NOTE = 'Si cambias tu peso o tu objetivo, los valores nuevos rigen desde ese día. Los días pasados se miden con los objetivos que tenían entonces.';
const HISTORY_LIMIT = 5;
const HISTORY_FIELDS = 3;

function palLabel(value: string): string {
  const level = Number(value);
  return value.trim() !== '' && Number.isFinite(level) ? (PAL_LABELS.get(level) ?? value) : value;
}

function trainingValue(sessions: number | null, note: string | null): string {
  if (sessions === null) return MISSING;
  const base = sessions === 0 ? 'Sin entrenamiento'
    : sessions === 1 ? '1 sesión por semana' : `${sessions} sesiones por semana`;
  return note ? `${base} · ${note}` : base;
}

function basicsOf(p: NutritionProfile): Row[] {
  const i = p.inputs;
  const pregnancy = p.mode === 'PREGNANCY';
  const rows: Row[] = [{ label: 'Edad', value: i.age === null ? MISSING : `${i.age} años` }];
  if (!pregnancy) rows.push({ label: 'Sexo', value: i.sex === null ? MISSING : i.sex === 'MALE' ? 'Hombre' : 'Mujer' });
  rows.push({ label: 'Altura', value: i.heightCm === null ? MISSING : `${measurement(i.heightCm)} cm` });
  rows.push({
    label: 'Peso',
    value: i.weightKg === null ? MISSING
      : `${measurement(i.weightKg)} kg${i.weightMeasuredOn ? ` (${shortDate(i.weightMeasuredOn)})` : ''}`,
  });
  if (pregnancy) {
    rows.push({ label: 'Peso antes del embarazo', value: i.prePregnancyWeightKg === null ? MISSING : `${measurement(i.prePregnancyWeightKg)} kg` });
  }
  rows.push({
    label: 'Actividad diaria',
    value: i.activityPal === null ? MISSING : palLabel(i.activityPal),
  });
  rows.push({ label: 'Entrenamiento', value: trainingValue(i.trainingSessionsPerWeek, i.trainingNote) });
  if (!pregnancy) rows.push({ label: 'Objetivo', value: i.goal === null ? MISSING : GOAL_LABELS[i.goal] });
  // No mode row: the header chip names the mode. In DOCTOR nothing is calculated from what is not there.
  return p.mode === 'DOCTOR' ? rows.filter((row) => row.value !== MISSING) : rows;
}

function targetsOf(p: NutritionProfile): Profile['targets'] {
  const rank = (code: string) => {
    const at = NUTRIENT_ORDER.indexOf(code);
    return at === -1 ? NUTRIENT_ORDER.length : at;
  };
  return p.targets.items
    .map((t, index) => ({ t, index }))
    .sort((a, b) => rank(a.t.nutrient) - rank(b.t.nutrient) || a.index - b.index)
    .map(({ t }) => {
      const explanation = t.explanation.replace(/\.$/, '');
      return {
        label: nutrientLabel(t.nutrient),
        value: targetValue(t.kind, t.displayValue, t.unit),
        source: explanation === '' ? t.sourceOrg : `${explanation} · ${t.sourceOrg}`,
      };
    });
}

function noteOf(p: NutritionProfile): string | null {
  if (p.mode === 'DOCTOR') return null; // no weight changes a goal
  if (p.mode === 'PREGNANCY' && p.trimester === 1) return 'Al entrar en el 2.º trimestre, la energía sube sola (+250 kcal, DGE).';
  if (p.mode === 'PREGNANCY' && p.trimester === 2) return 'Al entrar en el 3.er trimestre, la energía sube sola (+500 kcal, DGE).';
  return GENERAL_NOTE;
}

function historyOf(p: NutritionProfile): string[] {
  const rows = [...p.history].sort((a, b) => b.version - a.version);
  const oldestProfile = rows.filter((r) => r.origin === 'PROFILE').at(-1);
  return rows.slice(0, HISTORY_LIMIT).map((r) => {
    let text = 'cambio';
    if (r.origin === 'PROFILE') {
      if (r === oldestProfile) text = 'perfil creado por chat';
      else {
        const labels = [...new Set(r.changed.map(fieldLabel))];
        const shown = labels.slice(0, HISTORY_FIELDS).join(', ');
        text = labels.length === 0 ? 'perfil actualizado por chat'
          : `perfil actualizado por chat (${shown}${labels.length > HISTORY_FIELDS ? '…' : ''})`;
      }
    } else if (r.origin === 'MODE') text = 'modo cambiado';
    else if (r.origin === 'MIGRATED') text = 'perfil anterior importado';
    return `${shortDate(r.validFrom)}: ${text}`;
  });
}

function profileModel(p: NutritionProfile, subjectName: string | null): Profile {
  const chips = (v: string | null) => (v ?? '').split(/[,;]/).map((c) => c.trim()).filter((c) => c !== '');
  return {
    kind: 'PROFILE',
    subjectName,
    dueDate: p.dueDate === null ? null : longDate(p.dueDate),
    doctor: p.mode === 'DOCTOR' ? notCalculated(subjectName) : null,
    onboarded: p.onboarded || p.mode === 'DOCTOR',
    basics: basicsOf(p),
    food: [
      { label: 'Preferencias', chips: chips(p.food.preferences) },
      { label: 'No le gusta', chips: chips(p.food.dislikes) },
      { label: 'Intolerancias', chips: chips(p.food.intolerances) },
    ],
    targets: targetsOf(p),
    targetsSince: `vigentes desde ${shortDate(p.validFrom)}`,
    missing: p.targets.missing.map((m) => `${nutrientLabel(m.nutrient)}: falta ${m.fields.map(fieldLabel).join(', ')}`),
    note: noteOf(p),
    history: historyOf(p),
  };
}

/** Fixed-vocabulary label for the one log line per read. Never IDs, names, or body content. */
export function outcomeLabel(envelope: DataEnvelope<ProfileRead>): string {
  if (envelope.delivery === 'READY' && envelope.data) return envelope.data.presence;
  if (envelope.delivery === 'ERROR' && isSafeUIErrorCode(envelope.errorCode)) return envelope.errorCode;
  return 'UNEXPECTED';
}

function errorModel(code: SafeUIErrorCode | undefined, subjectName: string | null): ProfilePanelModel {
  // The kinds match panelError exactly; only the subject name rides along on the ones that name a person.
  const kind = panelError(code);
  return kind === 'SESSION' || kind === 'NOT_CONFIGURED' ? { kind } : { kind, subjectName };
}

/** Map one adapter envelope to exactly one deliberate panel. Pure; no React, no server imports. */
export function toProfilePanelModel(
  envelope: DataEnvelope<ProfileRead>,
  subjectName: string | null,
): ProfilePanelModel {
  switch (envelope.delivery) {
    case 'LOADING':
      return { kind: 'LOADING', subjectName };
    case 'ERROR':
      return errorModel(envelope.errorCode, subjectName);
    case 'READY': {
      const data = envelope.data;
      // A non-LIVE READY envelope is never shown on the live path: no mock in LIVE, structurally.
      if (envelope.environment !== 'LIVE' || envelope.authorization !== 'GRANTED' || !data) {
        return { kind: 'UNAVAILABLE', subjectName };
      }
      if (data.presence === 'ABSENT') return { kind: 'ABSENT', subjectName };
      return profileModel(data.profile, subjectName);
    }
    default: {
      const unmapped: never = envelope.delivery;
      void unmapped;
      return { kind: 'UNAVAILABLE', subjectName };
    }
  }
}
