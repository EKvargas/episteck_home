import type { ReactNode } from 'react';
import { RetryButton } from '../nutrition/RetryButton';
import styles from './finance.module.css';

export type FinanceStateKind = 'LOADING' | 'SESSION' | 'UNAVAILABLE' | 'DENIED' | 'NOT_CONFIGURED';

/** The title row, the same over the tabs and over a message. */
export function FinanceHeader({ updated = null }: { updated?: string | null }) {
  return (
    <header className={styles.header}>
      <h1>Finanzas</h1>
      {updated !== null && <p>{updated}</p>}
    </header>
  );
}

function Message({ children }: { children: ReactNode }) {
  return <section className={styles.card} role="alert">{children}</section>;
}

function StateBody({ kind, signInHref }: { kind: FinanceStateKind; signInHref: string }) {
  switch (kind) {
    case 'LOADING':
      return (
        <div className={styles.panel} role="status" aria-busy="true">
          <p className="visually-hidden">Cargando tus finanzas…</p>
          {[0, 1, 2].map((i) => (
            <div key={i} className={styles.card} aria-hidden="true">
              <div className={styles.skeletonTitle} />
              <div className={styles.skeleton} />
            </div>
          ))}
        </div>
      );
    case 'SESSION':
      return (
        <Message>
          <p>Inicia sesión para ver tus finanzas.</p>
          <a className={styles.action} href={signInHref}>Iniciar sesión</a>
        </Message>
      );
    case 'UNAVAILABLE':
      return (
        <Message>
          <p>Tus finanzas no responden ahora. Inténtalo de nuevo.</p>
          <RetryButton className={styles.action} />
        </Message>
      );
    case 'DENIED':
      return (
        <Message>
          <h2 className={styles.title}>Sin acceso</h2>
          <p>Estas finanzas solo las ve su dueño.</p>
        </Message>
      );
    case 'NOT_CONFIGURED':
      return <Message><p>Finanzas solo funciona con datos reales.</p></Message>;
    default: {
      const unmapped: never = kind;
      return unmapped;
    }
  }
}

/** The page when there is nothing to show yet, or nothing that can be shown. */
export function FinanceState({ kind, signInHref }: { kind: FinanceStateKind; signInHref: string }) {
  return (
    <div lang="es" className={styles.page} data-testid="finance-state" data-kind={kind}>
      <FinanceHeader />
      {kind === 'LOADING' && <div className={styles.tabsPlace} aria-hidden="true" />}
      <StateBody kind={kind} signInHref={signInHref} />
    </div>
  );
}
