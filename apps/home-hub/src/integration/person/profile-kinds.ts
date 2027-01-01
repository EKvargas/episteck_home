import type { SavedProfile } from '../health/health-contract.ts';
import type { Mode } from '../nutrition/profile-contract.ts';

/** One profile per person: Salud saves its kind, Nutrición the mode that belongs to it. */
export const PROFILE_KINDS = ['STANDARD', 'PREGNANCY', 'CARE'] as const satisfies readonly SavedProfile['kind'][];
export type ProfileKind = (typeof PROFILE_KINDS)[number];

const MODE_OF: Record<ProfileKind, Mode> = { STANDARD: 'GENERAL', PREGNANCY: 'PREGNANCY', CARE: 'DOCTOR' };

/** What a change of profile can change in Nutrición: nothing else of that profile is needed for it. */
export type NutritionState = { mode: Mode; dueDate: string | null; hasGoal: boolean; hasEarlierWeight: boolean };

export const nutritionMode = (kind: ProfileKind): Mode => MODE_OF[kind];

/** True when one of the two was changed alone, for example in the chat. The date counts where both have one: in a pregnancy. */
export function profilesDisagree(
  health: Pick<SavedProfile, 'kind' | 'dueDate'>, nutrition: { mode: Mode; dueDate: string | null },
): boolean {
  if (nutritionMode(health.kind) !== nutrition.mode) return true;
  return health.kind === 'PREGNANCY' && health.dueDate !== nutrition.dueDate;
}
