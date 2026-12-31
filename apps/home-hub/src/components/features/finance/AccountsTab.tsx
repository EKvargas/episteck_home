'use client';
import { useState } from 'react';
import type { FinanceDashboard } from '@/integration/finance/finance-contract';
import { LIGHTER_TREND, NO_EUR_BALANCES } from '@/integration/finance/finance-copy';
import { amount, approx, shortDay } from '@/integration/finance/finance-format';
import { accountState, inAccountsText, staleRateText, trendRange, unvaluedText, wholeEuros, type Range } from './finance-view';
import { LineChart } from './LineChart';
import styles from './finance.module.css';

const RANGES: { id: Range; label: string }[] = [{ id: 'month', label: '1 mes' }, { id: 'all', label: 'Todo' }];

export function AccountsTab({ have, history, today }: {
  have: FinanceDashboard['have']; history: FinanceDashboard['history']; today: string;
}) {
  const [range, setRange] = useState<Range>('all');
  const aboutTotal = [inAccountsText(have), staleRateText(have)].filter(Boolean).join(' ');
  const unvalued = unvaluedText(have.unvalued);
  const trend = trendRange(history, range);
  // One day is the figure above, not a line.
  const hasTrend = history.length > 1;
  const days = trend.map((point) => shortDay(point.day));
  const lighter = trend.map((point) => !point.complete);
  return (
    <section className={styles.card}>
      <div className={styles.top}>
        <h2 className={styles.title}>Lo que tienes</h2>
        {hasTrend && (
          <div className={styles.pills} role="group" aria-label="Rango">
            {RANGES.map(({ id, label }) => (
              <button key={id} type="button" aria-pressed={id === range} onClick={() => setRange(id)}>{label}</button>
            ))}
          </div>
        )}
      </div>
      <div>
        {have.totalEurMinor === null
          ? <p>{NO_EUR_BALANCES}</p>
          : <p className={styles.total}>{approx(have.totalEurMinor)}</p>}
        {aboutTotal !== '' && <p className={styles.muted}>{aboutTotal}</p>}
      </div>
      {hasTrend && (
        <LineChart
          key={range}
          places={days} series={[{ name: 'Total', tone: 'own', values: trend.map((point) => point.eurMinor), lighter }]}
          format={wholeEuros} ends={[days[0], days[days.length - 1]]} endValues
        />
      )}
      {hasTrend && lighter.some(Boolean) && <p className={styles.muted}>{LIGHTER_TREND}</p>}
      {have.accounts.length > 0 && (
        <ul className={styles.rows}>
          {have.accounts.map((account, i) => {
            const state = accountState(account, today);
            return (
              <li key={`${account.name} ${i}`}>
                <b>{account.name}</b>
                {account.amountMinor !== null && (
                  <b className={styles.number}>{amount(account.amountMinor, account.currency)}</b>
                )}
                <small className={state.caution ? styles.caution : undefined}>{state.text}</small>
              </li>
            );
          })}
        </ul>
      )}
      <p className={styles.muted}>{unvalued !== null && `${unvalued} `}Tus deudas no se restan aquí.</p>
    </section>
  );
}
