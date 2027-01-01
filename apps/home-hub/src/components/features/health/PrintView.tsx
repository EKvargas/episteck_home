import Link from 'next/link';
import { RetryButton } from '../nutrition/RetryButton';
import { printPath, type SheetName, type SaludView } from './health-format';
import type { Sheet } from './print-model';
import { PrintButton } from './PrintButton';
import { PrintPages } from './PrintPages';
import { SaludTabs } from './SaludTabs';
import { SubHeader } from './SubHeader';
import styles from './print.module.css';
import day from './TodayPanel.module.css';

/** `sheet`, or why there is none to print. `isRead` false: something on it could not be read. */
export type Printable = { kind: 'SHEET'; sheet: Sheet; isRead: boolean } | { kind: 'EMPTY' | 'UNREADABLE' };

/** One sheet on the screen: the way back, the other sheets, the button, and the pages as they come out of the printer. */
export function PrintView({ view, name, sheets, back, read, printable, person }: {
  view: SaludView; name: SheetName; sheets: { name: SheetName; label: string }[]; back: { label: string; href: string };
  /** As on the tabs: a page that has been open for days is an old sheet, and the button reads it again. */
  read: string | null;
  printable: Printable; person: string | null;
}) {
  const count = printable.kind === 'SHEET' ? printable.sheet.pages.length : 0;
  return (
    <section lang="es" aria-label="Imprimir" className={day.day} data-testid="print-view">
      <SaludTabs view={view} tabs={[]} title="Imprimir" read={read} />
      <SubHeader back={back} title={sheets.find((one) => one.name === name)!.label}>{count > 0 && (count === 1 ? '1 página' : `${count} páginas`)}</SubHeader>
      <nav aria-label="Hojas para imprimir" className={styles.sheets}>
        {sheets.map((one) => (
          <Link
            key={one.name} href={printPath(one.name, person)} prefetch={false}
            aria-current={one.name === name ? 'page' : undefined}
          >
            {one.label}
          </Link>
        ))}
      </nav>
      {printable.kind === 'SHEET' ? (
        <>
          <PrintButton className={`${day.main} ${styles.button}`} />
          {!printable.isRead && (
            <div role="status" className={`${day.card} ${day.message}`}>
              <p>No se pudo leer todo, y la hoja lo dice. Inténtalo de nuevo antes de imprimir.</p>
              <RetryButton className={day.action} />
            </div>
          )}
          <PrintPages sheet={printable.sheet} />
        </>
      ) : (
        <div role="status" className={`${day.card} ${day.message}`}>
          {printable.kind === 'EMPTY' ? <p>Todavía no hay una explicación para imprimir.</p> : (
            <>
              <p>No se pudo leer la explicación.</p>
              <RetryButton className={day.action} />
            </>
          )}
        </div>
      )}
    </section>
  );
}
