import { redirect } from 'next/navigation';
import { emergencyModel } from '@/components/features/health/emergency-model';
import { saludPath } from '@/components/features/health/health-format';
import { questionsPart } from '@/components/features/health/question-model';
import { storyModel, storyOutcome } from '@/components/features/health/story-model';
import { StoryPanel } from '@/components/features/health/StoryPanel';
import { readRange, urgentAlerts, type AlertFacts } from '@/components/features/health/today-model';
import type { HealthSummary } from '@/integration/health/health-contract';
import { readHealthDays, readHealthRecords, readHealthSummary } from '@/integration/health/health.server';
import { inTime, laterOf } from '@/integration/state/in-time';
import { SaludPanel, type LivePanelProps } from '../SaludPanel';

/**
 * How long the parts may take, in milliseconds, or as long as the summary when that is later. Somebody may be here for
 * the emergency sheet, so a list that is slower counts as failed, says so and can be read again.
 */
const PARTS_MS = 2_500;

/** Only what the calls and the questions need goes to the phone: today's date, two phones and the word for the doctor. */
const factsOf = ({ today, targets, profile }: HealthSummary): AlertFacts => ({
  today: today && { date: today.date },
  targets: targets && { payload: { doctorPhone: targets.payload.doctorPhone, emergencyPhone: targets.payload.emergencyPhone } },
  profile: { doctor: profile.doctor },
});

/** The summary, the last days for the warnings, the reports and the three parts of Entender, side by side. */
export function LiveStoryPanel({ searchParams }: LivePanelProps) {
  return (
    <SaludPanel
      view="explanation"
      searchParams={searchParams}
      read={async (context, now) => {
        const reading = readHealthSummary(context);
        const limit = laterOf(PARTS_MS, reading);
        const [summary, days, labs, story, questions, emergency] = await Promise.all([
          reading,
          inTime(readHealthDays(context, readRange(now)), limit),
          inTime(readHealthRecords(context, 'LAB'), limit),
          inTime(readHealthRecords(context, 'STORY'), limit),
          inTime(readHealthRecords(context, 'QUESTION'), limit),
          inTime(readHealthRecords(context, 'EMERGENCY'), limit),
        ]);
        return { summary, days, labs, story, questions, emergency, personId: context.personId };
      }}
      show={({ labs, personId, ...parts }, { summary, days, now, person, name, signInHref }) => {
        // The tab is not there either: an old address, or one of somebody else.
        if (!summary.profile.sections.includes('EXPLANATION')) redirect(saludPath('/health', person));
        const story = storyModel(parts.story, labs, urgentAlerts(summary, days ?? []), summary, days !== null);
        const questions = questionsPart(parts.questions);
        const emergency = emergencyModel(summary, parts.emergency, labs, name);
        return {
          outcome: storyOutcome({ story: story.kind, questions: questions.kind, isEmergencyRead: emergency.isRead, areLabsRead: labs.delivery === 'READY' }),
          panel: (
            <StoryPanel
              story={story} questions={questions} emergency={emergency} readAt={now.toISOString()}
              ask={{
                personId, person, signInHref, mayWrite: summary.mayWrite, facts: factsOf(summary),
                timezone: summary.settings?.payload.timezone ?? 'UTC',
              }}
            />
          ),
        };
      }}
    />
  );
}
