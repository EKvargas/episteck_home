import Link from 'next/link';
import { NO_ACCESS, ONE_PROFILE, WHO_MAY } from './choice-messages';
import { Disagreement } from './ChoiceForm';
import { saludPath } from './health-format';
import { disagreement, profileFacts, type ChoiceFacts } from './profile-choice-model';
import { SaludTabs } from './SaludTabs';
import fill from './Fill.module.css';
import styles from './ProfileChoice.module.css';
import day from './TodayPanel.module.css';

/**
 * The profile for somebody who may only look: what is set, and who can change it. `nutrition` is null where they may not
 * read Nutrición. This only spares them the work: both services refuse their write in any case.
 */
export function ProfileView({ saved, hasSettings, nutrition, person }: Omit<ChoiceFacts, 'nutrition'> & {
  nutrition: ChoiceFacts['nutrition'] | null; person: string | null;
}) {
  const set = profileFacts(saved);
  const differs = nutrition && disagreement({ saved, hasSettings, nutrition });
  return (
    <section lang="es" aria-label="Perfil" className={day.day} data-testid="profile-view">
      <SaludTabs view="today" tabs={[]} title="Perfil" />
      <p className={styles.lead}>{ONE_PROFILE}</p>
      {differs && <Disagreement text={differs} />}
      <div className={`${day.card} ${fill.lines}`}>
        {set === null ? <p className={day.verdict}>Todavía no se ha elegido un perfil.</p> : (
          <>
            <p className={day.verdict}>{set.title}</p>
            <p className={fill.help}>{set.about}</p>
            <ul>{set.lines.map(({ what, value }) => <li key={what}><span>{what}</span>{' '}<strong>{value}</strong></li>)}</ul>
          </>
        )}
      </div>
      <div className={`${day.card} ${day.message}`}>
        <p><strong>{NO_ACCESS}</strong> {WHO_MAY}</p>
        <Link className={day.action} href={saludPath('/health', person)} prefetch={false}>Volver a Hoy</Link>
      </div>
    </section>
  );
}
