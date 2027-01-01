import { Check, Circle, Diamond, Triangle } from '@phosphor-icons/react/ssr';
import type { StatusWord } from './today-model';
import styles from './TodayPanel.module.css';

const MARKS = { taken: Check, missing: Diamond, now: Circle, plain: null, urgent: Triangle } as const;

/** A status: its word, with a mark and a color that repeat it. */
export function Status({ word }: { word: StatusWord }) {
  const Mark = MARKS[word.tone];
  return (
    <span className={styles.status} data-tone={word.tone}>
      {Mark && <Mark aria-hidden="true" weight={word.tone === 'taken' ? 'bold' : 'fill'} className={styles.mark} />}
      {/* The check says "tomada" when only the hour is written. */}
      {word.tone === 'taken' && !word.text.startsWith('tomada') && <span className="visually-hidden">tomada </span>}
      <span>{word.text}</span>
    </span>
  );
}
