import React from 'react';
import styles from './Boundaries.module.css';

/** `onRetry`: what failed can be tried again here. `isPageWaiting`: the page is behind this and comes back as it was. */
export function ServiceUnavailableBoundary({ onRetry, isPageWaiting = false }: { onRetry?: () => void; isPageWaiting?: boolean }) {
  if (!onRetry) {
    return (
      <div className={styles.boundaryContainer}>
        <span className={styles.boundaryText}>Service is currently unavailable. Please try again later.</span>
      </div>
    );
  }
  return (
    <div role="alert" lang="es" className={styles.retryContainer}>
      <p>Olin no responde. Revisa la conexión y toca Reintentar.</p>
      {isPageWaiting && <p>Lo que estabas haciendo sigue aquí.</p>}
      <button type="button" onClick={onRetry}>Reintentar</button>
    </div>
  );
}
