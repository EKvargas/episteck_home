import { redirect } from 'next/navigation';
import { emergencyModel } from '@/components/features/health/emergency-model';
import { saludPath, type SheetName } from '@/components/features/health/health-format';
import { askedSheet, backOf, cardsSheet, doctorSheet, emergencySheet, printRange, sheetsOf, type About } from '@/components/features/health/print-model';
import { PrintView, type Printable } from '@/components/features/health/PrintView';
import { questionsPart } from '@/components/features/health/question-model';
import { storyModel } from '@/components/features/health/story-model';
import { readLine } from '@/components/features/health/today-model';
import type { DayView, HealthRecord, RecordKind } from '@/integration/health/health-contract';
import { readHealthDays, readHealthRecords, readHealthSummary } from '@/integration/health/health.server';
import type { F3ActiveContext } from '@/integration/home/active-context';
import type { DataEnvelope } from '@/integration/state/DataEnvelope';
import { SaludPanel, type LivePanelProps } from '../SaludPanel';

type List<K extends RecordKind> = DataEnvelope<HealthRecord<K>[]>;
/** What a sheet needs beside the summary and the reports: the same reads as its screen, and no more. */
type Parts =
  | { hoja: 'tarjetas'; story: List<'STORY'> }
  | { hoja: 'urgencias'; emergency: List<'EMERGENCY'> }
  | { hoja: 'medico'; days: DataEnvelope<DayView[]>; questions: List<'QUESTION'> }
  | { hoja: null };

async function readParts(context: F3ActiveContext, now: Date, hoja: unknown): Promise<Parts> {
  switch (hoja) {
    case 'tarjetas': return { hoja, story: await readHealthRecords(context, 'STORY') };
    case 'urgencias': return { hoja, emergency: await readHealthRecords(context, 'EMERGENCY') };
    case 'medico': {
      const [days, questions] = await Promise.all([readHealthDays(context, printRange(now)), readHealthRecords(context, 'QUESTION')]);
      return { hoja, days, questions };
    }
    default: return { hoja: null };
  }
}

/** The sheet, and for the log what on it could not be read. That the days are missing SaludPanel says itself. */
function sheetFrom(parts: Exclude<Parts, { hoja: null }>, labs: List<'LAB'>, days: DayView[] | null, about: About): { printable: Printable; missing: string[] } {
  const { summary, name } = about;
  const unread = (list: DataEnvelope<unknown>, word: string) => (list.delivery === 'READY' ? [] : [word]);
  const noLabs = unread(labs, 'WITHOUT_LABS');
  switch (parts.hoja) {
    case 'tarjetas': {
      const story = storyModel(parts.story, labs, [], summary, true);
      // A card shows no result of its own: without the reports the sheet lacks nothing.
      return story.kind === 'STORY'
        ? { printable: { kind: 'SHEET', sheet: cardsSheet(story, about), isRead: true }, missing: noLabs }
        : { printable: { kind: story.kind }, missing: [story.kind] };
    }
    case 'urgencias': {
      const missing = [...unread(parts.emergency, 'WITHOUT_EMERGENCY'), ...noLabs];
      const sheet = emergencySheet(emergencyModel(summary, parts.emergency, labs, name), about);
      return { printable: { kind: 'SHEET', sheet, isRead: missing.length === 0 }, missing };
    }
    case 'medico': {
      const missing = [...unread(parts.questions, 'WITHOUT_QUESTIONS'), ...noLabs];
      const sheet = doctorSheet({ days, labs, questions: questionsPart(parts.questions) }, about);
      return { printable: { kind: 'SHEET', sheet, isRead: missing.length === 0 && days !== null }, missing };
    }
  }
}

const OUTCOMES: Record<SheetName, string> = { tarjetas: 'CARDS', urgencias: 'EMERGENCY', medico: 'DOCTOR' };

/** One sheet to print, `?hoja=`. Whoever may look may print it: this writes nothing. */
export function LivePrintPanel({ searchParams }: LivePanelProps) {
  return (
    <SaludPanel
      view="today"
      log="print"
      searchParams={searchParams}
      read={async (context, now) => {
        const [summary, labs, parts] = await Promise.all([
          readHealthSummary(context), readHealthRecords(context, 'LAB'), readParts(context, now, searchParams.hoja),
        ]);
        return { summary, labs, parts, days: parts.hoja === 'medico' ? parts.days : undefined };
      }}
      show={({ labs, parts }, { summary, days, now, person, name }) => {
        // An old address, or a sheet that this person does not have.
        if (parts.hoja === null || askedSheet(parts.hoja, summary.profile) === null) redirect(saludPath('/health', person));
        const { printable, missing } = sheetFrom(parts, labs, days, { summary, name, now });
        return {
          outcome: [OUTCOMES[parts.hoja], ...missing].join('_'),
          isAlone: true,
          panel: (
            <PrintView
              view="today" name={parts.hoja} sheets={sheetsOf(summary.profile)} back={backOf(parts.hoja, summary.profile, person)}
              read={readLine(summary, now)} printable={printable} person={person}
            />
          ),
        };
      }}
    />
  );
}
