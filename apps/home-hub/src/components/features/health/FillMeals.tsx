import { useEffect, useRef } from 'react';
import type { Meal, Symptom } from '@/integration/health/health-contract';
import { toggleSymptom, write } from './fill-model';
import { Choice, TextField } from './FillParts';
import type { FillTabProps } from './FillPills';
import { capitalized, MEAL_LABELS, SYMPTOM_LABELS } from './health-format';
import styles from './Fill.module.css';
import day from './TodayPanel.module.css';

export function FillMeals({ fill, onChange }: FillTabProps) {
  return (
    <div className={`${day.card} ${styles.meals}`}>
      {(Object.entries(MEAL_LABELS) as [Meal, string][]).map(([meal, label]) => (
        <TextField
          key={meal} field={`meals.${meal}`} label={capitalized(label)} value={fill.now.meals[meal]}
          onWrite={(value) => onChange(write(fill, 'meals', { [meal]: value }))}
        />
      ))}
    </div>
  );
}

/** How the person felt. What cannot wait is said in the foot of the form, at the tap. */
export function FillSymptoms({ fill, onChange }: FillTabProps) {
  const flags = useRef<HTMLDivElement>(null);
  const isBreathless = fill.now.symptoms.flags.includes('BREATHLESSNESS');
  useEffect(() => {
    // The warning takes room at the bottom: on a small phone it must not cover what was just tapped.
    if (isBreathless) flags.current?.scrollIntoView({ block: 'nearest' });
  }, [isBreathless]);
  return (
    <div role="group" aria-label="¿Cómo se sintió?" className={`${day.card} ${styles.question}`}>
      <p className={styles.title}><span>¿Cómo se sintió?</span></p>
      <div ref={flags} className={styles.flags}>
        {(Object.entries(SYMPTOM_LABELS) as [Symptom, string][]).map(([symptom, label]) => (
          <Choice key={symptom} isOn={fill.now.symptoms.flags.includes(symptom)} onTap={() => onChange(toggleSymptom(fill, symptom))}>
            {capitalized(label)}
          </Choice>
        ))}
      </div>
      <TextField
        field="symptoms.text" label="Otra cosa" value={fill.now.symptoms.text}
        onWrite={(text) => onChange(write(fill, 'symptoms', { text }))}
      />
    </div>
  );
}
