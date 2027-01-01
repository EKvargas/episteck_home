'use client';

import { ArrowClockwise, CaretDown } from '@phosphor-icons/react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAppContext } from '@/components/providers/AppProvider';
import { saludPath, type SaludView, type Tab } from './health-format';
import { useLeaving } from './leaving';
import { useHeldRead } from './read-hold';
import styles from './SaludTabs.module.css';

/**
 * The top of every Salud screen: whose record it is and the tabs. A tab is a page, read when it opens.
 * `read` says which day the screen is about and when it was read. A screen without tabs has a `title` of its own.
 */
export function SaludTabs({ tabs, view, title = 'Salud', read = null }: { tabs: Tab[]; view: SaludView; title?: string; read?: string | null }) {
  const { activeContext, availableContexts, setContext } = useAppContext();
  const leaving = useLeaving();
  // Links carry `person` only when this URL does, as in the other areas.
  const person = useSearchParams().has('person') ? activeContext.personId : null;
  const name = availableContexts.find((one) => one.id === activeContext.personId)?.name;
  return (
    <header className={styles.header}>
      <div className={styles.titleRow}>
        <div className={styles.heading}>
          <h1 className={styles.title}>{title}</h1>
          {read && <ReadAgain read={read} />}
        </div>
        {availableContexts.length > 1 && (
          <div className={styles.person}>
            <span aria-hidden="true">{name}</span>
            <CaretDown aria-hidden="true" weight="bold" size={14} />
            {/* The phone's own list, over the name, which has as much of it as there is room for: the list has it whole. */}
            <select aria-label="Persona" value={activeContext.personId} onChange={({ target: { value } }) => leaving(() => setContext(value))}>
              {availableContexts.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
            </select>
          </div>
        )}
      </div>
      {tabs.length > 0 && (
        <nav aria-label="Salud" className={styles.tabs}>
          {tabs.map((tab) => (
            <Link
              key={tab.view}
              href={saludPath(tab.path, person)}
              prefetch={false}
              aria-current={tab.view === view ? 'page' : undefined}
            >
              {tab.label}
            </Link>
          ))}
        </nav>
      )}
    </header>
  );
}

/**
 * When the page was read, and the way to read it again. After a read that never came the time is still the old one, and it
 * says so. While something is not saved a tap reads nothing and says why, until it is saved or cleared.
 */
function ReadAgain({ read }: { read: string }) {
  const { isReading, isLate, read: readAgain, refusal } = useHeldRead();
  const words = refusal ?? `${isLate ? 'No se actualizó. ' : ''}${read}`;
  const isShort = isReading || refusal !== null || !isLate;
  return (
    <>
      <button type="button" className={styles.read} data-short={isShort || undefined} disabled={isReading} onClick={readAgain}>
        <span>{isReading ? 'Actualizando…' : words}</span>
        <ArrowClockwise aria-hidden="true" weight="bold" size={14} />
        {!isReading && <span className="visually-hidden">Actualizar</span>}
      </button>
      <span role="status" className="visually-hidden">{refusal}</span>
    </>
  );
}
