import { Diamond } from '@phosphor-icons/react/ssr';
import Link from 'next/link';
import { ONE_PROFILE } from '../health/choice-messages';
import styles from './ProfilePanel.module.css';

/**
 * The way from this profile to the one choice for both areas. `differs`: what each area says when they do not agree.
 * Without a `href` Salud has not answered yet; `isUnknown`: it did not answer, so nobody knows whether they agree.
 */
export function ProfileMatch({ href, mayChange = false, differs = null, isUnknown = false }: {
  href?: string; mayChange?: boolean; differs?: string | null; isUnknown?: boolean;
}) {
  return (
    <section lang="es" aria-label="Perfil de Nutrición y Salud" className={`${styles.surface} ${styles.match}`} data-apart={differs === null ? undefined : ''} data-testid="profile-match">
      {differs !== null && (
        <p data-testid="profiles-disagree">
          <Diamond aria-hidden="true" weight="fill" className={styles.matchMark} />
          <strong>Nutrición y Salud no coinciden.</strong> {differs}
        </p>
      )}
      <div className={styles.matchRow}>
        <p>{isUnknown ? 'No se pudo comparar con Salud ahora.' : ONE_PROFILE}</p>
        {href && <Link className={styles.matchLink} href={href} prefetch={false}>{mayChange ? 'Cambiar el perfil' : 'Ver el perfil'}</Link>}
      </div>
    </section>
  );
}
