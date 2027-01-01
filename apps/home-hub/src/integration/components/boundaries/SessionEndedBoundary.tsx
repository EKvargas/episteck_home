import React from 'react';
import styles from './Boundaries.module.css';

/** In place of a page with something entered when the session is over. It says nothing of what that was, or of whom. */
export function SessionEndedBoundary() {
  return (
    <main lang="es" className={styles.whole}>
      <div role="alert" className={styles.retryContainer} data-testid="session-ended">
        <p>Tu sesión terminó. Lo que no guardaste se perdió.</p>
        <a href="/login">Entrar otra vez</a>
      </div>
    </main>
  );
}
