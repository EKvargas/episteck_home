'use client';

import { CaretDown, Check, X } from '@phosphor-icons/react';
import { createContext, useContext, useId, type ReactNode } from 'react';
import { fieldText, type FieldProblem } from './fill-model';
import { dayLabel } from './fill-messages';
import { daysBefore } from './today-model';
import head from './SaludTabs.module.css';
import styles from './Fill.module.css';

// The parts that every tab of the day form is made of.

/** What is wrong with a field, and that somebody left it. */
type Checks = { problems: FieldProblem[]; onLeave: (field: string) => void };
const ChecksContext = createContext<Checks>({ problems: [], onLeave: () => {} });
export const FieldChecks = ChecksContext.Provider;

/** The problem of one field, for the field itself: its text, and what points to it. */
function useProblem(field: string) {
  const { problems, onLeave } = useContext(ChecksContext);
  const id = useId();
  const text = fieldText(problems, field);
  return {
    problem: text !== null && <p id={id} className={styles.problem}>{text}</p>,
    marks: text === null ? {} : { 'aria-invalid': true, 'aria-describedby': id },
    onBlur: () => onLeave(field),
  };
}

/** A problem that is not about one input: the hour of some pills, the level in the bottle. */
export const Problem = ({ field }: { field: string }) => useProblem(field).problem || null;

type FieldProps = { field: string; label: string; value: string; onWrite: (value: string) => void };

/** A number, as it is typed. The keyboard of a phone has only digits, and a comma for kilos. */
export function NumberField({ field, label, value, unit, hasComma = false, onWrite }: FieldProps & { unit?: string; hasComma?: boolean }) {
  const { problem, marks, onBlur } = useProblem(field);
  return (
    <div className={styles.number}>
      <label>
        <span>{label}</span>
        <input
          {...marks} type="text" inputMode={hasComma ? 'decimal' : 'numeric'} autoComplete="off" maxLength={12} data-field={field}
          value={value} onChange={(event) => onWrite(event.target.value)} onBlur={onBlur}
        />
        {unit && <span className={styles.unit}>{unit}</span>}
      </label>
      {problem}
    </div>
  );
}

/** Whatever is pasted stays whole: one that is too long is said under it, and by how much (see `problemsOf`). */
export function TextField({ field, label, value, onWrite }: FieldProps) {
  const { problem, marks, onBlur } = useProblem(field);
  return (
    <div className={styles.text}>
      <label>
        <span>{label}</span>
        <textarea
          {...marks} rows={1} data-field={field}
          value={value} onChange={(event) => onWrite(event.target.value)} onBlur={onBlur}
        />
      </label>
      {problem}
    </div>
  );
}

/** One answer that is on or off. A tap on it when it is on takes it back; the mark says it without the color. */
export function Choice({ isOn, tone = 'plain', onTap, children }: {
  isOn: boolean; tone?: 'plain' | 'taken' | 'skipped'; onTap: () => void; children: ReactNode;
}) {
  const Mark = tone === 'skipped' ? X : Check;
  return (
    <button type="button" className={styles.choice} data-tone={tone} aria-pressed={isOn} onClick={onTap}>
      {isOn && <Mark aria-hidden="true" weight="bold" className={styles.mark} />}
      <span>{children}</span>
    </button>
  );
}

export type DayChoice = 'today' | 'yesterday' | 'other';

/** What the screen is, the day it is about, and whose, unless it is the reader's own. Without `onDay` the day only shows. */
export function FillHeader({ title, date, today, name, onDay }: {
  title: string; date: string; today: string; name: string | null; onDay?: (choice: DayChoice) => void;
}) {
  const yesterday = daysBefore(today, 1);
  const open = date === today ? 'today' : date === yesterday ? 'yesterday' : date;
  return (
    <header className={head.header}>
      <div className={head.titleRow}>
        <div className={styles.heading}>
          <h1 className={head.title}>{title}</h1>
          {name && <p className={styles.whose} data-testid="whose">El día de {name}</p>}
        </div>
        {onDay ? (
          <div className={head.person}>
            <span aria-hidden="true">{dayLabel(date, today)}</span>
            <CaretDown aria-hidden="true" weight="bold" size={14} />
            <select aria-label="Día" value={open} onChange={(event) => onDay(event.target.value as DayChoice)}>
              {open === date && <option value={date}>{dayLabel(date, today)}</option>}
              <option value="today">{dayLabel(today, today)}</option>
              <option value="yesterday">{dayLabel(yesterday, today)}</option>
              <option value="other">Otro día</option>
            </select>
          </div>
        ) : <p className={styles.day}>{dayLabel(date, today)}</p>}
      </div>
    </header>
  );
}
