import { READING_MOMENTS, write } from './fill-model';
import { NumberField } from './FillParts';
import type { FillTabProps } from './FillPills';
import { atClock, capitalized, READING_LABELS } from './health-format';
import styles from './Fill.module.css';
import day from './TodayPanel.module.css';

/** Presión, morning and night, and the weight. */
export function FillPressure({ fill, onChange }: FillTabProps) {
  return (
    <>
      {READING_MOMENTS.map((moment) => {
        const label = capitalized(READING_LABELS[moment]);
        const entry = fill.now.bp[moment];
        const time = fill.view.bp?.find((reading) => reading.moment === moment)?.time;
        const field = (name: keyof typeof entry, text: string) => (
          <NumberField
            field={`bp.${moment}.${name}`} label={text} value={entry[name]}
            onWrite={(value) => onChange(write(fill, 'bp', { [moment]: { ...entry, [name]: value } }))}
          />
        );
        return (
          <div key={moment} role="group" aria-label={label} className={`${day.card} ${styles.question}`}>
            <p className={styles.title}><span>{label}</span>{time && <span className={styles.fact}>anotada {atClock(time)}</span>}</p>
            <div className={styles.reading}>
              {field('systolic', 'Alta')}
              {field('diastolic', 'Baja')}
              {field('pulse', 'Pulso')}
            </div>
          </div>
        );
      })}
      <div className={`${day.card} ${styles.weight}`}>
        <NumberField
          field="weight" label="Peso" unit="kg" hasComma value={fill.now.weight}
          onWrite={(value) => onChange(write(fill, 'weight', value))}
        />
      </div>
    </>
  );
}
