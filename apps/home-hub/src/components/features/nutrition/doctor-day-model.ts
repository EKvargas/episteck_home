import { MEALS, type HealthSummary } from '../../../integration/health/health-contract.ts';
import { MEAL_LABELS } from '../health/health-format.ts';

export type FoodKind = 'AVOID' | 'LIMITED' | 'ALLOWED';

/** What Nutrición shows of Salud when the doctor sets the goals. Words only: nothing here is counted or compared. */
export type DoctorDay = {
  /** What was noted today, in the order of the day. Null when this person's meals are not noted in Salud. */
  meals: { name: string; text: string }[] | null;
  /** The doctor's list, what to avoid first, without the parts that are empty. Null while nobody has it. */
  foods: { kind: FoodKind; items: string }[] | null;
};

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

export function doctorDay({ profile, today, targets }: Pick<HealthSummary, 'today' | 'targets'> & {
  profile: Pick<HealthSummary['profile'], 'sections'>;
}): DoctorDay {
  const noted = today?.meals ?? {};
  const list = targets?.payload.foods;
  const foods = ([['AVOID', list?.avoid], ['LIMITED', list?.limited], ['ALLOWED', list?.allowed]] as const)
    .flatMap(([kind, items]) => (items && items.length > 0 ? [{ kind, items: items.join(', ') }] : []));
  return {
    meals: !profile.sections.includes('MEALS') ? null
      : MEALS.flatMap((meal) => (noted[meal] ? [{ name: capital(MEAL_LABELS[meal]), text: noted[meal] }] : [])),
    foods: foods.length > 0 ? foods : null,
  };
}
