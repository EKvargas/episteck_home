import { useState } from 'react';
import {
  canRefill, chooseLevel, drunk, hasUnexplainedWater, levelsFor, levelText, levelWord, refill, removeRefill, savedLevel, UNEXPLAINED_WATER,
  writeLevel, type Level,
} from './fill-drinks';
import { write, type Entries } from './fill-model';
import { timesFor } from './fill-pills';
import { Choice, NumberField, Problem, TextField } from './FillParts';
import type { FillTabProps } from './FillPills';
import { litres } from './health-format';
import styles from './Fill.module.css';
import day from './TodayPanel.module.css';

/** Agua: what was in the bottle and what is left, by looking at it. The sum is a help; the review has the one of the service. */
export function FillWater({ fill, now, onChange }: FillTabProps) {
  const { other, otherText, refills } = fill.now.water;
  const [isWanted, setIsWanted] = useState(false);
  // A value is never hidden, whenever it comes; the fields stay while somebody clears them.
  const isOpen = isWanted || other !== '' || otherText !== '';
  const { isToday } = timesFor(fill, now);
  const { ml, status } = drunk(fill);
  const writeOther = (value: Partial<Entries['water']>) => {
    setIsWanted(true);
    onChange(write(fill, 'water', value));
  };
  return (
    <>
      <LevelCard which="opening" title="Al empezar el día" field="water.opening" fill={fill} onChange={onChange} />
      {refills.map((_, index) => (
        <LevelCard
          key={index} which={index} field={`water.refills.${index}`} fill={fill} onChange={onChange}
          title={index === 0 ? 'La rellené: ¿cuánto quedaba?' : `La rellené otra vez (${index + 1}): ¿cuánto quedaba?`}
          onRemove={() => onChange(removeRefill(fill, index))}
        />
      ))}
      <LevelCard which="closing" title={isToday ? '¿Cuánto queda ahora?' : '¿Cuánto quedó?'} field="water.closing" fill={fill} onChange={onChange} />
      {isOpen && (
        <div role="group" aria-label="Otro líquido" className={`${day.card} ${styles.other}`}>
          <TextField field="water.otherText" label="¿Qué tomó?" value={otherText} onWrite={(value) => writeOther({ otherText: value })} />
          <NumberField field="water.other" label="Cuántos ml" value={other} onWrite={(value) => writeOther({ other: value })} />
        </div>
      )}
      <div className={styles.buttons}>
        {canRefill(fill) && <button type="button" className={styles.side} onClick={() => onChange(refill(fill))}>La rellené</button>}
        {!isOpen && <button type="button" className={styles.side} onClick={() => setIsWanted(true)}>Otro líquido</button>}
      </div>
      {hasUnexplainedWater(fill)
        ? <p className={styles.hint}>{UNEXPLAINED_WATER}</p>
        : status === 'COMPLETE' && ml !== null
          ? <p className={styles.sum}>{isToday ? 'Ha tomado' : 'Tomó'} {litres(ml)}</p>
          : status === 'INCOMPLETE' && <p className={styles.hint}>Falta una medida para saber cuánto {isToday ? 'ha tomado' : 'tomó'}.</p>}
    </>
  );
}

/** One question about the bottle: a button for each level, or the ml when nobody said how much the bottle holds. */
function LevelCard({ which, title, field, fill, onChange, onRemove }: Pick<FillTabProps, 'fill' | 'onChange'> & {
  which: Level; title: string; field: string; onRemove?: () => void;
}) {
  const chosen = levelText(fill, which);
  const levels = levelsFor(fill.bottleMl, savedLevel(fill, which), chosen);
  return (
    <div role="group" aria-label={title} className={`${day.card} ${styles.question}`} data-field={levels.length > 0 ? field : undefined}>
      <p className={styles.title}>
        <span>{title}</span>
        {onRemove && <button type="button" className={styles.link} onClick={onRemove}>Quitar</button>}
      </p>
      {levels.length > 0 ? (
        <>
          <div className={styles.levels} data-many={levels.length > 5 || undefined}>
            {levels.map((ml) => (
              <Choice key={ml} isOn={chosen.trim() === String(ml)} onTap={() => onChange(chooseLevel(fill, which, ml))}>{levelWord(ml)}</Choice>
            ))}
          </div>
          <Problem field={field} />
        </>
      ) : <NumberField field={field} label="Agua en la botella" unit="ml" value={chosen} onWrite={(value) => onChange(writeLevel(fill, which, value))} />}
    </div>
  );
}
