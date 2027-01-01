import { Minus, Plus } from '@phosphor-icons/react';
import { addVoid, canAddVoid, countElsewhere, FILL_WORDS, removeLastVoid, type Fill } from './fill-drinks';
import type { FillTabProps } from './FillPills';
import { clock } from './health-format';
import styles from './Fill.module.css';
import day from './TodayPanel.module.css';

const FILLS: readonly Fill[] = ['QUARTER', 'HALF', 'THREE_QUARTERS', 'FULL'];
const PARTS: Record<Fill, number> = { QUARTER: 0.25, HALF: 0.5, THREE_QUARTERS: 0.75, FULL: 1 };

/** Orina: a tap for each time, on how full the bottle was. */
export function FillUrine({ fill, onChange }: FillTabProps) {
  const { voids, elsewhere } = fill.now.urine;
  const count = voids.length;
  const last = voids.at(-1);
  return (
    <>
      <div role="group" aria-label="¿Cuánto llenó la botella?" className={`${day.card} ${styles.question}`}>
        <p className={styles.title}><span>¿Cuánto llenó la botella?</span></p>
        <p className={styles.help}>Un toque por cada vez.</p>
        <div className={styles.fills}>
          {FILLS.map((one) => (
            <button key={one} type="button" className={styles.choice} disabled={!canAddVoid(fill)} onClick={() => onChange(addVoid(fill, one))}>
              <Bottle part={PARTS[one]} />
              <span>{FILL_WORDS[one]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className={`${day.card} ${styles.question}`} aria-live="polite">
        <p className={styles.title}><span>En la botella: {count === 0 ? 'nada anotado' : count === 1 ? '1 vez' : `${count} veces`}</span></p>
        {last && (
          <>
            <ol className={styles.voids}>
              {voids.map((one, index) => <li key={index}>{one.time && `${clock(one.time)} `}{FILL_WORDS[one.fill] ?? 'otra cantidad'}</li>)}
            </ol>
            <button type="button" className={styles.link} onClick={() => onChange(removeLastVoid(fill))}>
              Quitar la última: {FILL_WORDS[last.fill] ?? 'otra cantidad'}
            </button>
          </>
        )}
      </div>
      <div role="group" aria-label="En otro sitio" className={`${day.card} ${styles.counter}`}>
        <p className={styles.name}><span>En otro sitio</span><span className={styles.fact}>Solo las veces, sin medir</span></p>
        <button type="button" className={styles.choice} aria-label="Una vez menos en otro sitio" disabled={!elsewhere} onClick={() => onChange(countElsewhere(fill, -1))}>
          <Minus aria-hidden="true" weight="bold" />
        </button>
        <output aria-label="Veces en otro sitio">
          {elsewhere ?? <><span aria-hidden="true">—</span><span className="visually-hidden">nada anotado</span></>}
        </output>
        <button type="button" className={styles.choice} aria-label="Una vez más en otro sitio" onClick={() => onChange(countElsewhere(fill, 1))}>
          <Plus aria-hidden="true" weight="bold" />
        </button>
      </div>
    </>
  );
}

/** How full, as a picture. The word is beside it. */
function Bottle({ part }: { part: number }) {
  return (
    <svg className={styles.bottle} viewBox="0 0 20 28" aria-hidden="true">
      <rect x="3" y={26 - 19 * part} width="14" height={19 * part} />
      <path d="M7 1h6v4l4 3v18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8l4-3z" />
    </svg>
  );
}
