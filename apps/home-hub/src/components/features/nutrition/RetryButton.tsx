'use client';
import { useHeldRead } from '../health/read-hold';
import styles from './ProfilePanel.module.css';

/** What Reintentar reads, where it is not the page. */
export type Retry = { isReading: boolean; read: () => void };

/**
 * Reintentar is a fresh server render: a new mint and a new Nutrition call. `holds`: for a place beside something that
 * somebody writes. While that is not saved it reads nothing and says why.
 */
export function RetryButton({ label = 'Reintentar', pendingLabel = 'Reintentando…', className = styles.retry, retry, holds = false }: {
  label?: string;
  pendingLabel?: string;
  className?: string;
  retry?: Retry;
  holds?: boolean;
} = {}) {
  const page = useHeldRead(holds);
  const { isReading, read } = retry ?? page;
  return (
    <>
      <button type="button" className={className} disabled={isReading} onClick={read}>
        {isReading ? pendingLabel : page.refusal ?? label}
      </button>
      {page.isHeld && <span role="status" className="visually-hidden">{page.refusal}</span>}
    </>
  );
}
