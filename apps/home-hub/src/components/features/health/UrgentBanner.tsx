import { Phone, Triangle } from '@phosphor-icons/react/ssr';
import type { DayView, HealthSummary } from '../../../integration/health/health-contract';
import { RetryButton } from '../nutrition/RetryButton';
import { callDoctor, phoneHref } from './health-format';
import { urgentAlerts, type AlertFacts, type UrgentAlert } from './today-model';
import styles from './UrgentBanner.module.css';

/**
 * What asks for a call now, on every tab of Salud and in every profile. Nothing at all when nothing does.
 * `days` is null when they could not be read: then a warning may be missing, and that is said here too.
 */
export function UrgentBanner({ summary, days }: { summary: HealthSummary; days: DayView[] | null }) {
  const alerts = urgentAlerts(summary, days ?? []);
  return (
    <>
      {alerts.length > 0 && <AlertCard label="Avisos urgentes" testId="urgent-banner" alerts={alerts} summary={summary} />}
      {days === null && (
        <div lang="es" role="status" className={styles.unknown} data-testid="days-unknown">
          <p>No se pudieron leer los días anteriores. Puede faltar un aviso.</p>
          <RetryButton className={styles.retry} holds />
        </div>
      )}
    </>
  );
}

/** The warnings, the most serious first, and under them the call. There is at least one. */
export function AlertCard({ label, testId, alerts, summary, hasCall = true }: {
  label: string; testId?: string; alerts: UrgentAlert[]; summary: AlertFacts; hasCall?: boolean;
}) {
  return (
    <section lang="es" aria-label={label} className={styles.banner} data-testid={testId}>
      <ul className={styles.alerts}>
        {alerts.map((alert, index) => (
          <li key={index}>
            <Triangle aria-hidden="true" weight="fill" className={styles.mark} />
            <span>{alert.text}</span>
          </li>
        ))}
      </ul>
      {hasCall && <Calls hasEmergency={alerts[0].code === 'CALL_NOW'} summary={summary} />}
    </section>
  );
}

/** The doctor's phone, unless it is on the screen already, and before it the one for emergencies: each a call with one tap. */
export function Calls({ hasEmergency, hasDoctor = true, summary }: { hasEmergency: boolean; hasDoctor?: boolean; summary: AlertFacts }) {
  return (
    <div className={styles.calls}>
      {hasEmergency && (
        <Call
          label="Llamar a emergencias" phone={summary.targets?.payload.emergencyPhone ?? null}
          shortest={3} missing="Falta el teléfono de emergencias"
        />
      )}
      {hasDoctor && <Call label={callDoctor(summary.profile)} phone={summary.targets?.payload.doctorPhone ?? null} missing="Falta el teléfono del médico" />}
    </div>
  );
}

/** The phone always shows as somebody wrote it, also when there is no link: it may not surely dial right. */
function Call({ label, phone, shortest, missing }: { label: string; phone: string | null; shortest?: number; missing: string }) {
  if (!phone?.trim()) return <p className={styles.noLink}>{missing}</p>;
  const href = phoneHref(phone, shortest);
  if (!href) return <p className={styles.noLink}>{label}: {phone}</p>;
  return (
    <a className={styles.call} href={href}>
      <span>{label}</span>{' '}
      <span className={styles.number}><Phone aria-hidden="true" weight="fill" className={styles.phone} /><span>{phone}</span></span>
    </a>
  );
}
