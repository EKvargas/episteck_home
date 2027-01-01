'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState, useTransition } from 'react';
import { giveUpDocument, isRouterWaiting, openInNewDocument } from '@/components/providers/router-requests';
import { ServiceUnavailableBoundary } from '@/integration/components/boundaries/ServiceUnavailableBoundary';
import { useAddress } from './address';
import { listedLines } from './fill-entered';
import { note } from './fill-flow';
import { conflictText, formAlerts, lastSaved, listedAlerts, refusalText, unreadText } from './fill-messages';
import { fillTabs, type FillState, type FillTab } from './fill-model';
import { firstMoment } from './fill-pills';
import { hasUnsaved, useFillKeeper } from './FillKeeper';
import { FillClosed } from './FillClosed';
import { FillMeals, FillSymptoms } from './FillMeals';
import { FillFoot } from './FillFoot';
import { FieldChecks, FillHeader, type DayChoice } from './FillParts';
import { FillPills } from './FillPills';
import { FillPressure } from './FillPressure';
import { FillReview } from './FillReview';
import { FillUrine } from './FillUrine';
import { FillWater } from './FillWater';
import { saludPath, saludTabs } from './health-format';
import { InnerTabs, openOf, openTab } from './InnerTabs';
import { useLeaving } from './leaving';
import { PanelMessage } from './PanelMessage';
import { SaludTabs } from './SaludTabs';
import { daysBefore, localClock } from './today-model';
import { useFillDay, type FillPage } from './useFillDay';
import { FILL_PATH, useFillFlow, type FillFlow } from './useFillFlow';
import styles from './Fill.module.css';
import segments from './segments.module.css';
import day from './TodayPanel.module.css';

const TICK_MS = 10_000;

/** The time, often enough for "Ahora" to be gone soon after midnight, and `tick` to have it exactly. */
function useNow(): [Date, () => void] {
  const [now, setNow] = useState(() => new Date());
  const tick = useCallback(() => setNow(new Date()), []);
  useEffect(() => {
    const timer = setInterval(tick, TICK_MS);
    return () => clearInterval(timer);
  }, [tick]);
  return [now, tick];
}

/**
 * "Llenar el día": one tab for each part of the day, then "¿Está bien?". Nothing is saved before a yes there.
 * While the router still waits for an older page, the form opens in a document of its own: when that request fails, Next
 * loads the address that it was for, and everything entered is gone (see router-requests.ts). Nothing is entered yet, and
 * if it is, it comes first. The new document has no older request, so this happens once. `isStuck`: it did not come.
 */
export function FillForm(given: FillPage) {
  const { kept, earlier } = useFillKeeper();
  const [needsDocument] = useState(() => isRouterWaiting() && !hasUnsaved(kept, earlier));
  const [isStuck, setStuck] = useState(false);
  useEffect(() => {
    if (needsDocument && !isStuck) openInNewDocument(() => setStuck(true));
  }, [needsDocument, isStuck]);
  // Whoever goes away before it is there wants another page by then.
  useEffect(() => giveUpDocument, []);
  if (!needsDocument) return <OpenForm {...given} />;
  if (isStuck) return <ServiceUnavailableBoundary onRetry={() => setStuck(false)} />;
  return <PanelMessage view="today" kind="LOADING" signInHref={given.signInHref} />;
}

function OpenForm(given: FillPage) {
  const [now, tick] = useNow();
  const read = useFillDay(given);
  const flow = useFillFlow(read, now);
  const { page } = read;
  const { earlier } = useFillKeeper();
  const [opensAt] = useState(() => firstMoment(flow.fill, now));
  const retry = { isReading: flow.isReading, read: flow.reread };
  const { instead, unread, isUnsaved } = flow;
  if (instead === 'VIEW_ONLY') return <FillClosed person={page.person} unsaved={isUnsaved ? retry : undefined} />;
  const noDay = instead ?? (flow.isStale ? unread : null);
  if (noDay) {
    return (
      <>
        <SaludTabs view="today" tabs={saludTabs({ sections: [] })} />
        <PanelMessage
          view="today" kind={noDay} signInHref={page.signInHref} isUnsaved={isUnsaved}
          retry={instead === null || isUnsaved ? retry : undefined}
        />
      </>
    );
  }
  if (flow.isStale) return <PanelMessage view="today" kind="LOADING" signInHref={page.signInHref} />;
  if ('draft' in flow.step) {
    return <FillReview page={page} flow={flow} draft={flow.step.draft} now={now} hasRest={earlier.length > 0} unsaved={listedAlerts(earlier, page.facts, now)} />;
  }
  return <Entry page={page} flow={flow} now={now} tick={tick} opensAt={opensAt} />;
}

type Parts = { page: FillPage; flow: FillFlow; now: Date };

function Entry({ page, flow, now, tick, opensAt }: Parts & { tick: () => void; opensAt: ReturnType<typeof firstMoment> }) {
  const { fill, date, name, viewerId, problems, outdated, change, leaveField } = flow;
  const isPreparing = flow.step.at === 'PREPARING';
  const { person, sections, view } = page;
  const router = useRouter();
  const params = useAddress();
  const { earlier, setEarlier } = useFillKeeper();
  const leaving = useLeaving();
  const [isGoing, startGoing] = useTransition();
  const listed = useMemo(() => listedLines(earlier), [earlier]);
  const today = localClock(now, fill.timezone).date;
  const tabs = fillTabs({ sections }, fill.view.doses.length + fill.view.otherPills.length > 0);
  const open = openOf(tabs, params.get('tab'), tabs[0].id) ?? tabs[0];
  const next = tabs.at(tabs.indexOf(open) + 1);

  function goToDay(choice: DayChoice) {
    leaving(() => {
      // The address without a date is today: from there, today is only read again.
      if (choice === 'today' && !params.has('dia')) flow.readToday();
      else if (choice === 'today') go(saludPath(FILL_PATH, person));
      else if (choice === 'yesterday') go(saludPath(FILL_PATH, person, { dia: daysBefore(today, 1) }));
      else go(saludPath('/health/dias', person));
    });
  }
  const go = (path: string) => startGoing(() => router.push(path));

  const onChange = (state: FillState) => {
    // An hour that was entered just now is measured with the clock of now, not of some seconds ago.
    tick();
    change(state);
  };
  const parts = { fill, now, onChange };
  const hasSymptoms = (id: FillTab['id']) => id === 'MEALS' || id === 'SYMPTOMS';
  const alerts = formAlerts(fill, earlier, page.facts, now, hasSymptoms(open.id));
  const saved = lastSaved(fill.view, viewerId, now, fill.timezone);
  const panelOf = ({ id, note }: FillTab) => (
    <div className={styles.panel}>
      {/* On the first tab, so that the others have its place: with a warning in the foot the longest one is full. */}
      {saved && id === tabs[0].id && <p className={styles.saved} data-testid="last-saved">{saved}</p>}
      {id === 'PILLS' && <FillPills {...parts} opensAt={opensAt} />}
      {id === 'WATER' && <FillWater {...parts} />}
      {id === 'URINE' && <FillUrine {...parts} />}
      {id === 'PRESSURE' && <FillPressure {...parts} />}
      {id === 'MEALS' && <FillMeals {...parts} />}
      {hasSymptoms(id) && <FillSymptoms {...parts} />}
      {note && <p className={styles.hint}>{note}</p>}
    </div>
  );
  const session = flow.isSignedOut
    ? note(refusalText('draft', 'SESSION_INVALID', { name: name ?? '', isOwn: name === null, isUnknown: false }), 'SIGN_IN') : null;
  const lost = flow.unread ? note(unreadText(flow.unread)) : session;
  const retry = { isReading: flow.isReading, read: flow.reread };
  const newer = view.date === date && view.version !== fill.view.version ? view : { savedBy: null, savedByName: null, savedAt: null };

  // What somebody entered now would be gone with this day, when the other one comes or its page does not.
  if (isGoing) return <PanelMessage view="today" kind="LOADING" signInHref={page.signInHref} />;
  return (
    <section lang="es" aria-label="Llenar el día" className={`${day.day} ${styles.form}`} data-testid="fill">
      <FillHeader title="Llenar el día" date={date} today={today} name={name} onDay={goToDay} />
      {listed.length > 0 && (
        <section aria-label="Esto habías anotado" className={`${day.card} ${styles.earlier}`}>
          <p className={styles.title}>
            <span>Esto habías anotado</span>
            <button type="button" className={styles.link} onClick={() => setEarlier([])}>Quitar</button>
          </p>
          <p>Anótalo otra vez si falta.</p>
          <ul>{listed.map((line, index) => <li key={index}><span>{line.what}</span> <strong>{line.value}</strong></li>)}</ul>
        </section>
      )}
      <FieldChecks value={{ problems, onLeave: leaveField }}>
        <InnerTabs
          name="tab" label="Qué anotar" className={`${segments.segments} ${styles.tabs}`} value={tabs[0].id}
          tabs={tabs.map((tab) => ({ id: tab.id, label: tab.label, panel: tab === open ? panelOf(tab) : null }))}
        />
      </FieldChecks>
      {outdated
        ? (
          <FillFoot
            note={{
              text: outdated === 'LIST'
                ? 'La lista de pastillas cambió mientras llenabas el día. No se guardó nada tuyo todavía.'
                : conflictText(newer, viewerId, now, fill.timezone),
              action: null,
            }}
            unread={lost && { note: lost }}
            alerts={alerts}
            page={page}
            // The day on the screen is the old one until it was read again.
            main={lost
              ? { label: flow.isReading ? 'Reintentando…' : 'Reintentar', isBusy: flow.isReading, onTap: flow.reread }
              : { label: 'Ver el día actualizado', isBusy: flow.isReading, onTap: flow.showNewer }}
          />
        ) : (
          <FillFoot
            note={flow.message}
            // A save that failed for the same reason has said it already.
            unread={lost && flow.message?.action !== 'SIGN_IN' ? { note: lost, retry: lost.action ? undefined : retry } : null}
            alerts={alerts}
            page={page}
            side={next && { label: <>{next.label}<span aria-hidden="true"> ›</span></>, testId: 'next-tab', onTap: () => openTab('tab', next.id) }}
            main={{ label: isPreparing ? 'Preparando…' : 'Revisar', isBusy: isPreparing, onTap: flow.review }}
          />
        )}
    </section>
  );
}
