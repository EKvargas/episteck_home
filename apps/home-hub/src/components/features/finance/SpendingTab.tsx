'use client';
import { useState } from 'react';
import type { FinanceDashboard, SpendingMonth } from '@/integration/finance/finance-contract';
import { paceText } from '@/integration/finance/finance-copy';
import { approx, monthName, shortDay } from '@/integration/finance/finance-format';
import {
  capitalized, helpAmounts, helpShares, paceLines, periodView, shortText, spendingCards, wholeEuros, type Period, type PeriodView,
  type SpendingCard,
} from './finance-view';
import { Legend, LineChart, type Series } from './LineChart';
import { Pills } from './Pills';
import { StackedBars } from './StackedBars';
import { Trips } from './Trips';
import styles from './finance.module.css';

const PERIODS: { id: Period; label: string }[] = [
  { id: 'this', label: 'Este mes' },
  { id: 'previous', label: 'Mes pasado' },
  { id: 'three', label: '3 meses' },
];
const NAMES = { own: 'Tus gastos', other: 'Ayuda a la familia' };

const nameOf = ({ month }: SpendingMonth) => capitalized(monthName(month));

/** One month against the one before it. Without anything spent there is no line to draw. */
function Pace({ month, previous, today }: { month: SpendingMonth; previous: SpendingMonth | null; today: string }) {
  if (month.totalEurMinor === 0 && !previous?.totalEurMinor) return null;
  const lines = paceLines(month, previous);
  const comparison = previous && paceText(month, previous, today);
  const series: Series[] = [{ name: nameOf(month), tone: 'own', values: lines.current }];
  if (previous && lines.previous) series.unshift({ name: nameOf(previous), tone: 'other', values: lines.previous });
  return (
    <>
      {comparison !== null && (
        <p><b>{comparison.lead}</b> <span className={styles.muted}>{comparison.rest}</span></p>
      )}
      <Legend items={[...series].reverse()} />
      <LineChart
        places={lines.days} series={series} format={wholeEuros} ends={[lines.days[0], lines.days[lines.days.length - 1]]} zero
      />
    </>
  );
}

function ThreeMonths({ view }: { view: PeriodView }) {
  if (view.totalEurMinor === 0) return null;
  return (
    <>
      <Legend items={[{ name: NAMES.own, tone: 'own' }, { name: NAMES.other, tone: 'other' }]} />
      <StackedBars
        names={NAMES}
        format={wholeEuros}
        rows={[...view.months].reverse().map((month) => ({
          label: nameOf(month), own: month.ownEurMinor, other: month.helpEurMinor, total: month.totalEurMinor,
        }))}
      />
    </>
  );
}

function HelpThisYear({ year, from, people }: FinanceDashboard['helpYear']) {
  const shares = helpShares(people);
  return (
    <section className={styles.card}>
      <div>
        <h2 className={styles.title}>Ayuda a la familia este año</h2>
        {from > `${year}-01-01` && <p className={styles.muted}>Desde el {shortDay(from)}, cuando empiezan los datos</p>}
      </div>
      <ul className={styles.rows}>
        {people.map((person, i) => {
          const [first, ...rest] = helpAmounts(person);
          return (
            <li key={person.label}>
              <b>{person.label}</b>
              <div className={styles.number}>
                <b>{first}</b>
                {rest.map((sum) => <p key={sum} className={styles.muted}>y {sum}</p>)}
              </div>
              {shares[i] !== null && (
                <span className={styles.bar} data-tone="other" aria-hidden="true"><i style={{ width: `${shares[i]}%` }} /></span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Months({ spending, today, period, onPeriod }: {
  spending: FinanceDashboard['spending']; today: string; period: Period; onPeriod: (period: Period) => void;
}) {
  const view = periodView(spending, period);
  const short = shortText(view);
  return (
    <section className={styles.card}>
      <h2 className={styles.title}>Lo que gastaste</h2>
      <Pills name="Período" options={PERIODS} chosen={period} onChoose={onPeriod} />
      <div>
        <p className={styles.figure}>{approx(view.totalEurMinor)}</p>
        <p className={styles.muted}>
          Entraron {wholeEuros(view.incomeEurMinor)}. Te quedaron {wholeEuros(view.netEurMinor)}.
          {' '}Ayuda a la familia: {wholeEuros(view.helpEurMinor)}.
        </p>
      </div>
      {period === 'three'
        ? <ThreeMonths view={view} />
        : <Pace key={period} month={view.months[0]} previous={view.previous} today={today} />}
      {short !== null && <p className={styles.muted}>{short}</p>}
      <p className={styles.muted}>
        Los cambios de la familia no cuentan como gasto. La tarjeta de crédito aparece como un solo pago al mes.
      </p>
    </section>
  );
}

/** One card at a time, so that there is little to scroll. */
export function SpendingTab({ spending, trips, helpYear, today, chosen, onChoose }: {
  spending: FinanceDashboard['spending']; trips: FinanceDashboard['trips']; helpYear: FinanceDashboard['helpYear']; today: string;
  chosen: SpendingCard; onChoose: (card: SpendingCard) => void;
}) {
  // Here and not in the card, which goes away while another one is open.
  const [period, setPeriod] = useState<Period>('this');
  const cards = spendingCards({ trips, helpYear });
  // A newer answer may no longer have the chosen card.
  const open = cards.some(({ id }) => id === chosen) ? chosen : 'months';
  return (
    <>
      {cards.length > 1 && <Pills name="Qué ver" options={cards} chosen={open} onChoose={onChoose} />}
      {open === 'months' && <Months spending={spending} today={today} period={period} onPeriod={setPeriod} />}
      {open === 'trips' && <Trips trips={trips} />}
      {open === 'family' && <HelpThisYear {...helpYear} />}
    </>
  );
}
