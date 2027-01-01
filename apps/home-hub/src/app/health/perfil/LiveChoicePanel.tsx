import { PanelCard, PanelMessage, type MessageKind } from '@/components/features/health/PanelMessage';
import { nutritionFacts } from '@/components/features/health/profile-choice-model';
import { ProfileChoice } from '@/components/features/health/ProfileChoice';
import { ProfileView } from '@/components/features/health/ProfileView';
import { panelError } from '@/components/features/nutrition/panel-error';
import { RetryButton } from '@/components/features/nutrition/RetryButton';
import day from '@/components/features/health/TodayPanel.module.css';
import { readHealthSummary } from '@/integration/health/health.server';
import { readNutritionProfile } from '@/integration/nutrition/profile.server';
import { SaludPanel, type LivePanelProps } from '../SaludPanel';

/** Without Nutrición nobody can say what a yes would change there, so there is no form. */
function nutritionMissing(kind: MessageKind, signInHref: string) {
  if (kind === 'SESSION') return <PanelMessage view="today" kind={kind} signInHref={signInHref} />;
  return (
    <PanelCard view="today" role="alert">
      <p>Nutrición no responde ahora. Inténtalo de nuevo.</p>
      <RetryButton className={day.action} />
    </PanelCard>
  );
}

/**
 * The profile of Salud and the mode of Nutrición, read side by side, and the form that sets both. Whoever may not
 * manage this Salud, or not read this Nutrición, sees what is set and who can change it.
 */
export function LiveChoicePanel({ searchParams }: LivePanelProps) {
  return (
    <SaludPanel
      view="today"
      log="profile"
      searchParams={searchParams}
      read={async (context) => {
        const [summary, nutrition] = await Promise.all([readHealthSummary(context), readNutritionProfile(context)]);
        return { summary, nutrition, personId: context.personId };
      }}
      show={({ nutrition: read, personId }, { summary: { settings, mayManage }, person, signInHref }) => {
        const health = { saved: settings?.payload.profile ?? null, hasSettings: settings !== null };
        const failure = read.data ? null : panelError(read.errorCode);
        const nutrition = read.data ? nutritionFacts(read.data) : null;
        if (!mayManage || failure === 'DENIED') {
          return { outcome: 'VIEW_ONLY', isAlone: true, panel: <ProfileView {...health} nutrition={nutrition} person={person} /> };
        }
        if (!nutrition) return { outcome: `NUTRITION_${failure}`, panel: nutritionMissing(failure ?? 'UNAVAILABLE', signInHref) };
        return {
          outcome: settings ? 'CHOICE' : 'FIRST_CHOICE', isAlone: true,
          panel: <ProfileChoice page={{ personId, person, signInHref, facts: { ...health, nutrition } }} />,
        };
      }}
    />
  );
}
