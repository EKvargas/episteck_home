import Link from 'next/link';
import type { ReactNode } from 'react';
import type { PanelErrorKind } from '../nutrition/panel-error';
import { RetryButton, type Retry } from '../nutrition/RetryButton';
import { NOTHING_READ, UNSAVED, viewLabel, type SaludView } from './health-format';
import styles from './TodayPanel.module.css';

/** A card that is all a tab has to show. */
export function PanelCard({ view, role, busy, children }: {
  view: SaludView; role?: 'status' | 'alert'; busy?: boolean; children: ReactNode;
}) {
  return (
    <section
      lang="es" aria-label={viewLabel(view)} className={`${styles.card} ${styles.message}`} role={role}
      aria-busy={busy || undefined} data-testid={`salud-${view}`}
    >
      {children}
    </section>
  );
}

export type MessageKind = 'LOADING' | 'EMPTY' | 'NOT_SET_UP' | PanelErrorKind;

/**
 * A tab without a record to show. Every one says what to do next. `setUp`: where the profile is chosen, for whoever may
 * choose it (`setUpHref`). `retry`: what "Reintentar" reads, for a screen that does not read the page; it is there then
 * for whatever a later read may change. `isUnsaved`: what somebody entered waits behind the message.
 */
export function PanelMessage({ view, kind, signInHref, setUp = null, retry, isUnsaved = false }: {
  view: SaludView; kind: MessageKind; signInHref: string; setUp?: string | null; retry?: Retry; isUnsaved?: boolean;
}) {
  const again = retry && <RetryButton className={styles.action} retry={retry} />;
  switch (kind) {
    case 'LOADING':
      return <PanelCard view={view} role="status" busy><p>Cargando Salud…</p></PanelCard>;
    case 'EMPTY':
    case 'NOT_SET_UP':
      return (
        <PanelCard view={view}>
          <p className={styles.verdict}>{NOTHING_READ[kind]}</p>
          {setUp === null ? <p>Falta elegir el perfil. Lo puede hacer quien tiene permiso para administrar los datos de salud de esta persona.</p> : (
            <>
              <p>Para empezar, elige el perfil. Es el mismo para Nutrición y Salud.</p>
              <Link className={styles.action} href={setUp} prefetch={false}>Elegir el perfil</Link>
            </>
          )}
          {again}
        </PanelCard>
      );
    case 'DENIED':
      return (
        <PanelCard view={view} role="alert">
          <p>No tienes permiso para ver los datos de salud de esta persona. Pídelo a quien administra Olin en casa.</p>
          {isUnsaved && <p>{UNSAVED}</p>}
          {again}
        </PanelCard>
      );
    case 'SESSION':
      return (
        <PanelCard view={view} role="alert">
          <p>Tu sesión terminó. Inicia sesión para ver Salud.</p>
          <a className={styles.action} href={signInHref}>Iniciar sesión</a>
        </PanelCard>
      );
    case 'UNAVAILABLE':
      return (
        <PanelCard view={view} role="alert">
          <p>{NOTHING_READ[kind]}</p>
          <RetryButton className={styles.action} retry={retry} />
        </PanelCard>
      );
    case 'INVALID':
    case 'NOT_CONFIGURED':
      return <PanelCard view={view} role="alert"><p>{NOTHING_READ[kind]}</p>{again}</PanelCard>;
    default: {
      const unmapped: never = kind;
      void unmapped;
      return null;
    }
  }
}
