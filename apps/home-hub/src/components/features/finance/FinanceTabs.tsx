'use client';
import { useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { useAppContext } from '@/components/providers/AppProvider';
import type { FinanceDashboard } from '@/integration/finance/finance-contract';
import { AccountsTab } from './AccountsTab';
import { DebtsTab } from './DebtsTab';
import { FinanceHeader } from './FinanceStates';
import { PotsTab } from './PotsTab';
import { SpendingTab } from './SpendingTab';
import { SummaryTab } from './SummaryTab';
import { FINANCE_TABS, hasModifier, parseTab, updatedText, type FinanceTab, type Period, type SpendingCard } from './finance-view';
import styles from './finance.module.css';

const neverChanges = () => () => {};
const readerTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The switcher of the other pages may be on somebody else. These finances are the viewer's all the same. */
function WhoseFinances() {
  const { viewer, activeContext, presentationContext } = useAppContext();
  if (activeContext.personId === viewer.id) return null;
  return <p className={styles.whose}>Estas son tus finanzas, no las de {presentationContext.name}.</p>;
}

/**
 * The finance page over one payload. The open tab lives in the URL, so Back and a reload work; changing it
 * asks the server for nothing.
 */
export function FinanceTabs({ data, initialTab, updatedAt }: {
  data: FinanceDashboard;
  /** The tab when the URL names none. */
  initialTab: FinanceTab;
  /** When the banks were last read (`lastSyncAt`). */
  updatedAt: string | null;
}) {
  const params = useSearchParams();
  const asked = params.getAll('tab');
  const open = asked.length === 0 ? initialTab : parseTab(asked.length === 1 ? asked[0] : asked);
  // The server does not know the reader's time zone, so the time appears once the page runs in the browser.
  const timeZone = useSyncExternalStore(neverChanges, readerTimeZone, () => null);
  const buttons = useRef(new Map<FinanceTab, HTMLButtonElement>());
  const [spendingCard, setSpendingCard] = useState<SpendingCard>('months');
  const [spendingPeriod, setSpendingPeriod] = useState<Period>('this');

  const openTab = (tab: FinanceTab) => {
    if (tab !== open) {
      const query = new URLSearchParams(params.toString());
      query.set('tab', tab);
      window.history.pushState(null, '', `?${query}`);
    }
    // Also from a card of the summary, which is about to be hidden.
    buttons.current.get(tab)?.focus();
  };

  const openFromSummary = (tab: FinanceTab) => {
    // The summary speaks of this month, and another card or period may have been left open there.
    if (tab === 'gastos') {
      setSpendingCard('months');
      setSpendingPeriod('this');
    }
    openTab(tab);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (hasModifier(event)) return;
    const last = FINANCE_TABS.length - 1;
    const at = FINANCE_TABS.findIndex((tab) => tab.id === open);
    const next = { ArrowLeft: at === 0 ? last : at - 1, ArrowRight: at === last ? 0 : at + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    openTab(FINANCE_TABS[next].id);
  };

  const panels: Record<FinanceTab, ReactNode> = {
    resumen: <SummaryTab data={data} openTab={openFromSummary} />,
    deudas: <DebtsTab debts={data.debts} rates={data.rates} today={data.today} />,
    potes: <PotsTab pots={data.pots} have={data.have} />,
    gastos: (
      <SpendingTab
        spending={data.spending} trips={data.trips} helpYear={data.helpYear} today={data.today}
        chosen={spendingCard} onChoose={setSpendingCard} period={spendingPeriod} onPeriod={setSpendingPeriod}
      />
    ),
    cuentas: <AccountsTab have={data.have} history={data.history} today={data.today} />,
  };

  return (
    <div lang="es" className={styles.page} data-testid="finance-tabs">
      <FinanceHeader updated={timeZone && updatedText(updatedAt, data.today, timeZone)} />
      <WhoseFinances />
      <div role="tablist" aria-label="Finanzas" className={styles.tabs} onKeyDown={onKeyDown}>
        {FINANCE_TABS.map(({ id, label }) => (
          <button
            key={id}
            ref={(button) => {
              if (button) buttons.current.set(id, button);
              return () => { buttons.current.delete(id); };
            }}
            type="button"
            role="tab"
            id={`finance-tab-${id}`}
            aria-controls={`finance-panel-${id}`}
            aria-selected={id === open}
            tabIndex={id === open ? 0 : -1}
            onClick={() => openTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {/* All five stay mounted: a closed tab keeps its period, its range and its open list. */}
      {FINANCE_TABS.map(({ id }) => (
        <div
          key={id}
          role="tabpanel"
          id={`finance-panel-${id}`}
          aria-labelledby={`finance-tab-${id}`}
          tabIndex={0}
          hidden={id !== open}
          className={styles.panel}
        >
          {panels[id]}
        </div>
      ))}
    </div>
  );
}
