import type { DebtRow, FinanceDashboard } from '@/integration/finance/finance-contract';
import { rateText, referenceText, toFixText } from '@/integration/finance/finance-copy';
import { amount, approx } from '@/integration/finance/finance-format';
import { barShares, debtLine, debtSums, noneOwed, ownAndMarket } from './finance-view';
import { Legend, LineChart, type Series } from './LineChart';
import styles from './finance.module.css';

function DebtRows({ rows, today, bars = false }: { rows: DebtRow[]; today: string; bars?: boolean }) {
  const shares = barShares(rows.map((row) => row.eurMinor));
  return (
    <ul className={styles.rows}>
      {rows.map((row, i) => {
        const line = debtLine(row, today);
        return (
          <li key={`${row.label} ${row.currency}`}>
            <b>{row.label}</b>
            <b className={styles.number}>{amount(row.totalMinor, row.currency)}</b>
            <small className={line.caution ? styles.caution : undefined}>{line.text}</small>
            {bars && shares[i] !== null && (
              <span className={styles.bar} data-tone="own" aria-hidden="true"><i style={{ width: `${shares[i]}%` }} /></span>
            )}
            {/* Where there is no bar to compare with, another currency says its value in euros. */}
            {!bars && row.currency !== 'EUR' && row.eurMinor !== null && (
              <small className={styles.number}>{approx(row.eurMinor)}</small>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Rates({ rates }: { rates: FinanceDashboard['rates'] }) {
  const { days, own, market } = ownAndMarket(rates.exchanges);
  const comparison = rateText(rates.averageDiffPct);
  const reference = referenceText(rates);
  const series: Series[] = [
    { name: 'Dólar paralelo', tone: 'other', values: market, gap: 'sin referencia' }, { name: 'Tu tasa', tone: 'own', values: own },
  ];
  // The market keeps its place in the value box; without any rate it has no line to explain.
  const drawn = series.filter(({ values }) => values.some((value) => value !== null));
  return (
    <section className={styles.card}>
      <div>
        <h2 className={styles.title}>Tu tasa y el mercado</h2>
        <p className={styles.muted}>Bolívares por dólar en cada cambio</p>
      </div>
      {days.length === 0 ? <p>Todavía no hay cambios para comparar</p> : (
        <>
          {comparison !== null && (
            <p><b>{comparison.lead}</b> <span className={styles.muted}>{comparison.rest}</span></p>
          )}
          <Legend items={drawn.reverse()} />
          <LineChart
            places={days} series={series} format={(value) => amount(Math.round(value * 100), 'VES')}
            ends={[days[0], days[days.length - 1]]} dots
          />
          {reference !== null && <p className={styles.muted}>{reference}</p>}
        </>
      )}
    </section>
  );
}

export function DebtsTab({ debts, rates, today }: {
  debts: FinanceDashboard['debts']; rates: FinanceDashboard['rates']; today: string;
}) {
  const [first, ...rest] = debtSums(debts.owedToMe);
  const none = noneOwed(debts.toFix).debts;
  return (
    <>
      <section className={styles.card}>
        <div className={`${styles.top} ${styles.titleLine}`}>
          <h2 className={styles.title}>Te deben</h2>
          {first !== undefined && (
            <div className={styles.number}>
              <p className={styles.figure}>{first}</p>
              {rest.map((sum) => <p key={sum} className={styles.muted}>y {sum}</p>)}
            </div>
          )}
        </div>
        {debts.owedToMe.length > 0
          ? <DebtRows rows={debts.owedToMe} today={today} bars />
          : none !== null && <p>{none}</p>}
        {debts.toFix.map((item) => (
          <p key={`${item.exchangeRef} ${item.counterparty}`} className={styles.muted}>{toFixText(item)}</p>
        ))}
      </section>
      <section className={styles.card}>
        <h2 className={styles.title}>Tú debes</h2>
        {debts.iOwe.length === 0 ? <p>No debes nada</p> : <DebtRows rows={debts.iOwe} today={today} />}
      </section>
      <Rates rates={rates} />
    </>
  );
}
