import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import { RetryButton, type Retry } from '../nutrition/RetryButton';
import type { Note } from './fill-flow';
import { saludPath } from './health-format';
import type { UrgentAlert } from './today-model';
import { AlertCard } from './UrgentBanner';
import type { FillPage } from './useFillDay';
import styles from './Fill.module.css';
import day from './TodayPanel.module.css';

/** What the last read of the day left open. `retry`: reads it again, where the main button does not. */
export type Unread = { note: Note; retry?: Retry };
type Button = { label: ReactNode; onTap: () => void; isBusy?: boolean; testId?: string };

/**
 * What stays in view above the bar of the app: what just happened, and under it the next steps. `children` come before
 * both, and `isUrgent` says that they are a call that cannot wait. `unread`: what is on the screen may not be the last word.
 */
export function Foot({ children, isUrgent = false, note, unread = null, page, side, main }: {
  children?: ReactNode; isUrgent?: boolean; note: Note | null; unread?: Unread | null; page: Pick<FillPage, 'person' | 'signInHref'>; side?: Button; main: Button;
}) {
  const retry = unread?.retry;
  return (
    <div className={isUrgent ? `${day.foot} ${styles.urgent}` : day.foot} data-urgent={isUrgent || undefined}>
      {children}
      <div role="status">
        {(note || unread) && (
          <div className={styles.message} data-testid="fill-message">
            {note && <Words note={note} page={page} />}
            {unread && (
              <div className={styles.unread}>
                <Words note={unread.note} page={page} />
                {retry && <RetryButton className={styles.link} retry={retry} />}
              </div>
            )}
          </div>
        )}
      </div>
      <div className={styles.buttons}>
        {side && <button type="button" className={styles.side} disabled={side.isBusy} data-testid={side.testId} onClick={side.onTap}>{side.label}</button>}
        <button type="button" className={styles.main} disabled={main.isBusy} data-main-button onClick={main.onTap}>{main.label}</button>
      </div>
    </div>
  );
}

/** A note, and the way on that it names. */
function Words({ note: { text, action }, page }: { note: Note; page: Pick<FillPage, 'person' | 'signInHref'> }) {
  return (
    <>
      <p>{text}</p>
      {action === 'SIGN_IN' && <a className={styles.link} href={page.signInHref} target="_blank" rel="noreferrer">Entrar en otra pestaña</a>}
      {action === 'BACK' && <Link className={styles.link} href={saludPath('/health', page.person)} prefetch={false}>Volver a Hoy</Link>}
    </>
  );
}

/** The foot of the day form: over the rest, a call that cannot wait. */
export function FillFoot({ alerts = [], page, ...rest }: Omit<ComponentProps<typeof Foot>, 'children' | 'isUrgent' | 'page'> & {
  alerts?: UrgentAlert[]; page: Pick<FillPage, 'person' | 'signInHref' | 'facts'>;
}) {
  return (
    <Foot page={page} isUrgent={alerts.length > 0} {...rest}>
      <div role="status" className={styles.alert}>
        {alerts.length > 0 && <AlertCard label="Avisos urgentes" alerts={alerts} summary={page.facts} />}
      </div>
    </Foot>
  );
}
