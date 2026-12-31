'use client';
import { useState, type ReactNode } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import type { FinanceDashboard } from '@/integration/finance/finance-contract';
import { heldNote, NO_EUR_BALANCES, openItemCode, openItemText } from '@/integration/finance/finance-copy';
import { approx } from '@/integration/finance/finance-format';
import { connectionsFirst, debtSums, noneOwed, peopleText, periodView, shortText, type FinanceTab } from './finance-view';
import styles from './finance.module.css';

const FIRST_ITEMS = 3;

/** A card that opens a tab: the button is its title, and its tap area is the whole card. */
function DoorCard({ title, onOpen, children }: { title: string; onOpen: () => void; children: ReactNode }) {
  return (
    <section className={`${styles.card} ${styles.door}`}>
      <h2 className={styles.title}>
        <button type="button" onClick={onOpen}>
          {title}
          <CaretRight aria-hidden="true" weight="bold" size={16} />
        </button>
      </h2>
      {children}
    </section>
  );
}

/** One side of the debts: the largest currency in full size, the rest under it. */
function DebtSide({ label, sums, none, children }: { label: string; sums: string[]; none: string; children?: ReactNode }) {
  if (sums.length === 0) return <div><p>{none}</p></div>;
  const [first, ...rest] = sums;
  return (
    <div>
      <p className={styles.muted}>{label}</p>
      <p className={styles.figure}>{first}</p>
      {rest.map((sum) => <p key={sum} className={styles.muted}>y {sum}</p>)}
      {children}
    </div>
  );
}

function OpenItems({ items }: { items: FinanceDashboard['openItems'] }) {
  const [all, setAll] = useState(false);
  const more = items.length - FIRST_ITEMS;
  return (
    <section className={styles.card}>
      <h2 className={styles.title}>Por resolver con Olin</h2>
      {items.length === 0 ? <p>Nada pendiente</p> : (
        <ul className={`${styles.rows} ${styles.items}`} id="finance-open-items">
          {(all ? items : items.slice(0, FIRST_ITEMS)).map((item, i) => {
            const code = openItemCode(item);
            return (
              <li key={i}>
                <span>
                  {openItemText(item)}
                  {code !== null && <small>{code}</small>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {more > 0 && (
        <button
          type="button"
          className={styles.action}
          aria-expanded={all}
          aria-controls="finance-open-items"
          onClick={() => setAll(!all)}
        >
          {all ? 'Ver menos' : `Ver ${more} más`}
        </button>
      )}
    </section>
  );
}

export function SummaryTab({ data, openTab }: { data: FinanceDashboard; openTab: (tab: FinanceTab) => void }) {
  const { have, debts, openItems } = data;
  const month = periodView(data.spending, 'this');
  const note = heldNote(have);
  return (
    <>
      <DoorCard title="Lo que tienes" onOpen={() => openTab('cuentas')}>
        <div>
          {have.totalEurMinor === null
            ? <p>{NO_EUR_BALANCES}</p>
            : <p className={styles.total}>{approx(have.totalEurMinor)}</p>}
          {note !== null && <p className={styles.muted}>{note}</p>}
        </div>
      </DoorCard>
      <DoorCard title="Deudas" onOpen={() => openTab('deudas')}>
        <div className={styles.two}>
          <DebtSide label="Te deben" sums={debtSums(debts.owedToMe)} none={noneOwed(debts.toFix).summary}>
            <p className={styles.muted}>{peopleText(debts.owedToMe)}</p>
            {debts.toFix.length > 0 && <p className={styles.muted}>Falta fijar una parte</p>}
          </DebtSide>
          <DebtSide label="Tú debes" sums={debtSums(debts.iOwe)} none="No debes nada" />
        </div>
      </DoorCard>
      <DoorCard title="Este mes" onOpen={() => openTab('gastos')}>
        <div className={styles.two}>
          <div>
            <p className={styles.muted}>Gastaste</p>
            <p className={styles.figure}>{approx(month.totalEurMinor)}</p>
          </div>
          <div>
            <p className={styles.muted}>Te quedaron</p>
            <p className={styles.figure}>{approx(month.netEurMinor)}</p>
          </div>
        </div>
        {shortText(month) !== null && <p className={styles.muted}>Faltan datos: el motivo está en Gastos.</p>}
      </DoorCard>
      <OpenItems items={connectionsFirst(openItems)} />
    </>
  );
}
