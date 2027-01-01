import { unstable_rethrow } from 'next/navigation';
import { PROFILE_PATH, saludPath } from '@/components/features/health/health-format';
import { disagreement, nutritionFacts } from '@/components/features/health/profile-choice-model';
import { ProfileMatch } from '@/components/features/nutrition/ProfileMatch';
import { panelError } from '@/components/features/nutrition/panel-error';
import { readHealthSummary } from '@/integration/health/health.server';
import type { F3ActiveContext } from '@/integration/home/active-context';
import type { ProfileRead } from '@/integration/nutrition/profile-contract';

/** `read`: the profile that this page already read. */
export type ProfileMatchProps = { context: F3ActiveContext; person: string | null; read: ProfileRead };

/** One read of Salud, on its own: Nutrición never waits for it. Whoever may not see that Salud learns nothing of it. */
export async function LiveProfileMatch({ context, person, read }: ProfileMatchProps) {
  const href = saludPath(PROFILE_PATH, person);
  let summary: Awaited<ReturnType<typeof readHealthSummary>> | null;
  try {
    summary = await readHealthSummary(context);
  } catch (error) {
    unstable_rethrow(error);
    summary = null;
  }
  const { data } = summary ?? {};
  const failure = data ? null : panelError(summary?.errorCode);
  const settings = data?.settings ?? null;
  const differs = data ? disagreement({ saved: settings?.payload.profile ?? null, hasSettings: settings !== null, nutrition: nutritionFacts(read) }) : null;
  // One line per read, fixed vocabulary only: never IDs, names, or which profile it is.
  console.info(`nutrition.match outcome=${failure ?? (differs === null ? 'SAME' : 'APART')}`);
  return failure === 'DENIED' ? null : (
    <ProfileMatch href={href} mayChange={data?.mayManage ?? false} differs={differs} isUnknown={failure !== null} />
  );
}
