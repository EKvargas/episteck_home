import type { FinanceDashboard, HeldMoney, Pot } from '@/integration/finance/finance-contract';
import { placeText } from '@/integration/finance/finance-copy';
import { amount } from '@/integration/finance/finance-format';
import { moveLine, potsNote, potSums } from './finance-view';
import styles from './finance.module.css';

function PotCard({ pot }: { pot: Pot }) {
  const { label, currency, balanceMinor: balance, moves } = pot;
  const advanced = balance !== null && balance < 0;
  // An advanced pot has no money to be anywhere; one of unknown balance only says a place it has.
  const place = advanced || (balance === null && pot.place === null) ? null : placeText(pot.place, balance);
  return (
    <section className={styles.card}>
      <div className={styles.top}>
        <div>
          <h2 className={styles.title}>{label}</h2>
          {place !== null && <p className={styles.muted}>{place}</p>}
          {balance === null && <p>No sé cuánto hay</p>}
          {advanced && <p>Le estás adelantando {amount(-balance, currency)}</p>}
        </div>
        {balance !== null && !advanced && <p className={`${styles.figure} ${styles.number}`}>{amount(balance, currency)}</p>}
      </div>
      {moves.length > 0 && (
        <ul className={styles.rows}>
          {moves.map((move, i) => {
            const line = moveLine(move, currency);
            return (
              <li key={`${move.ref} ${i}`}>
                <b>{line.what}</b>
                <b className={styles.number}>{line.amount}</b>
                <small>{line.when}</small>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function PotsTab({ pots, held }: { pots: FinanceDashboard['pots']; held: HeldMoney[] }) {
  const [first, ...rest] = potSums(held);
  const note = potsNote(held);
  return (
    <>
      <section className={styles.card}>
        <div className={`${styles.top} ${styles.titleLine}`}>
          <h2 className={styles.title}>Dinero que guardas</h2>
          {first !== undefined && (
            <div className={styles.number}>
              <p className={styles.figure}>{first}</p>
              {rest.map((sum) => <p key={sum} className={styles.muted}>y {sum}</p>)}
            </div>
          )}
        </div>
        {pots.length === 0
          ? <p>No guardas dinero de nadie</p>
          : <p className={styles.muted}>Es de tu familia, no tuyo.{note !== null && ` ${note}`}</p>}
      </section>
      {/* A pot is a label and a currency: the same person can have two. */}
      {pots.map((pot) => <PotCard key={`${pot.label} ${pot.currency}`} pot={pot} />)}
    </>
  );
}
