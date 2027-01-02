import type { Trip } from '@/integration/finance/finance-contract';
import { approx } from '@/integration/finance/finance-format';
import { barShares, tripMissingText, tripRows, wholeEuros } from './finance-view';
import styles from './finance.module.css';

/** What each trip cost: the newest one by word, and one line for every older one. */
export function Trips({ trips }: { trips: Trip[] }) {
  if (trips.length === 0) return null;
  const [newest, ...older] = trips;
  const rows = tripRows(newest.groups);
  const shares = barShares(rows.map((row) => row.eurMinor));
  return (
    <section className={styles.card}>
      <h2 className={styles.title}>Viajes</h2>
      <div className={`${styles.top} ${styles.titleLine}`}>
        <b className={styles.ownWords}>{newest.name}</b>
        <p className={styles.figure}>{approx(newest.totalEurMinor)}</p>
      </div>
      {rows.length > 0 && (
        <ul className={styles.rows}>
          {rows.map((row, i) => (
            <li key={i}>
              <b>{row.word}</b>
              <b className={styles.number}>{wholeEuros(row.eurMinor)}</b>
              <small>{row.line}</small>
              <span className={styles.bar} data-tone="own" aria-hidden="true"><i style={{ width: `${shares[i]}%` }} /></span>
            </li>
          ))}
        </ul>
      )}
      {newest.missing.length > 0 && (
        <div>
          {newest.missing.map((cost, i) => <p key={i} className={`${styles.muted} ${styles.ownWords}`}>{tripMissingText(cost)}</p>)}
        </div>
      )}
      {older.length > 0 && (
        <ul className={styles.rows}>
          {older.map((trip) => (
            <li key={trip.ref}>
              <b>{trip.name}</b>
              <b className={styles.number}>{approx(trip.totalEurMinor)}</b>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
