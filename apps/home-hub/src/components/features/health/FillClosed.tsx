import Link from 'next/link';
import { RetryButton, type Retry } from '../nutrition/RetryButton';
import { saludPath, UNSAVED } from './health-format';
import head from './SaludTabs.module.css';
import day from './TodayPanel.module.css';

/**
 * The address of the form, for somebody who may only look. `unsaved`: what they entered before the permission ended is
 * still there, and can be saved when it is back, so leaving asks as from the form.
 */
export function FillClosed({ person, unsaved }: { person: string | null; unsaved?: Retry }) {
  return (
    <section lang="es" aria-label="Llenar el día" className={day.day} data-testid="fill-closed">
      <header className={head.header}><h1 className={head.title}>Llenar el día</h1></header>
      <div className={`${day.card} ${day.message}`}>
        <p>Puedes ver estos datos, pero no llenarlos.</p>
        {unsaved && (
          <>
            <p>{UNSAVED}</p>
            <RetryButton className={day.action} retry={unsaved} />
          </>
        )}
        <Link className={day.action} href={saludPath('/health', person)} prefetch={false}>Volver a Hoy</Link>
      </div>
    </section>
  );
}
