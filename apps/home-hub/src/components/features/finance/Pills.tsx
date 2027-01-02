import styles from './finance.module.css';

/** A row of buttons, one of them always chosen. */
export function Pills<T extends string>({ name, options, chosen, onChoose }: {
  /** What the row chooses, for a screen reader. */
  name: string;
  options: { id: T; label: string }[];
  chosen: T;
  onChoose: (id: T) => void;
}) {
  return (
    <div className={styles.pills} role="group" aria-label={name}>
      {options.map(({ id, label }) => (
        <button key={id} type="button" aria-pressed={id === chosen} onClick={() => onChoose(id)}>{label}</button>
      ))}
    </div>
  );
}
