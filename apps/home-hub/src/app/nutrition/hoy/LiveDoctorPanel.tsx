import { unstable_rethrow } from 'next/navigation';
import { saludPath } from '@/components/features/health/health-format';
import { doctorDay } from '@/components/features/nutrition/doctor-day-model';
import { DoctorDay, DoctorDayMissing } from '@/components/features/nutrition/DoctorDay';
import { panelError } from '@/components/features/nutrition/panel-error';
import { readHealthSummary } from '@/integration/health/health.server';
import { resolveLiveSubject } from '@/integration/home/live-subject.server';

type SearchParams = Record<string, string | string[] | undefined>;

async function readRecords(searchParams: SearchParams) {
  const subject = await resolveLiveSubject(searchParams);
  // Without a session, or on an address that is about to change, the day over this one says so.
  if (subject.status !== 'OK' || subject.stale) return { outcome: 'SKIPPED' };
  const { data, errorCode } = await readHealthSummary(subject.context);
  return data ? { outcome: 'DAY', data, person: subject.linkPerson } : { outcome: panelError(errorCode) };
}

/** One read of Salud, on its own: Nutrición never waits for it. Whoever may not see that Salud learns nothing of it. */
export async function LiveDoctorPanel({ searchParams }: { searchParams: SearchParams }) {
  let records: Awaited<ReturnType<typeof readRecords>>;
  try {
    records = await readRecords(searchParams);
  } catch (error) {
    unstable_rethrow(error);
    records = { outcome: 'UNAVAILABLE' };
  }
  // One line per read, fixed vocabulary only: never IDs, names, dates, or values.
  console.info(`nutrition.doctor outcome=${records.outcome}`);
  if (records.data) {
    const day = doctorDay(records.data);
    const person = records.person ?? null;
    // Hoy of Salud does not say what was eaten: the page of the day does.
    const href = day.meals?.length ? saludPath('/health/dias', person, { dia: records.data.today!.date }) : saludPath('/health', person);
    return <DoctorDay day={day} href={href} />;
  }
  return records.outcome === 'DENIED' || records.outcome === 'SKIPPED' ? null : <DoctorDayMissing />;
}
