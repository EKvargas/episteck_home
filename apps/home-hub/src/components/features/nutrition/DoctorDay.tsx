import Link from 'next/link';
import type { DoctorDay as DoctorDayModel } from './doctor-day-model';
import { FoodMark } from './FoodMark';
import styles from './TodayPanel.module.css';

const WORDS = { AVOID: 'Evitar', LIMITED: 'Poco', ALLOWED: 'Puede' } as const;

/** Under "Las metas las pone el médico.": what the doctor says about food, and then what was noted in Salud today. */
export function DoctorDay({ day: { meals, foods }, href }: { day: DoctorDayModel; href: string }) {
  return (
    <>
      <section className={`${styles.card} ${styles.record}`} aria-labelledby="doctor-foods" data-testid="doctor-foods">
        <h2 id="doctor-foods" className={styles.title}>Lista del médico</h2>
        {foods === null ? <p className={styles.hint}>Falta la lista de alimentos del médico.</p> : (
          <ul className={styles.rows}>
            {foods.map(({ kind, items }) => (
              <li key={kind} className={styles.recordRow} data-food={kind}>
                <span className={styles.foodWord}><FoodMark kind={kind} />{WORDS[kind]}</span>{' '}
                <strong>{items}</strong>
              </li>
            ))}
          </ul>
        )}
      </section>
      {meals !== null && (
        <section className={`${styles.card} ${styles.record}`} aria-labelledby="doctor-meals" data-testid="doctor-meals">
          <div className={styles.recordHead}>
            <h2 id="doctor-meals" className={styles.title}>Lo que comió hoy</h2>
            <Link className={styles.link} href={href} prefetch={false}>Ver en Salud</Link>
          </div>
          {meals.length === 0 ? <p className={styles.hint}>Todavía no hay nada anotado.</p> : (
            <ul className={styles.rows}>
              {meals.map(({ name, text }) => <li key={name} className={styles.recordRow}><span>{name}</span>{' '}<strong>{text}</strong></li>)}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

/** The records could not be read: what the day says without them is still true. */
export function DoctorDayMissing() {
  return (
    <div className={`${styles.card} ${styles.record}`} data-testid="doctor-missing">
      <p className={styles.hint}>Salud no responde ahora: faltan las comidas y la lista del médico.</p>
    </div>
  );
}
