import { Check, Triangle } from '@phosphor-icons/react/ssr';
import { FoodMark } from '../nutrition/FoodMark';
import { Picture } from './pictures';
import type { Block, CardView } from './story-model';
import type { AlertFacts } from './today-model';
import { TrendChart } from './TrendChart';
import { Calls } from './UrgentBanner';
import day from './TodayPanel.module.css';
import styles from './StoryPanel.module.css';

/** Its drawing and its title, as they are among the six. */
export function CardTile({ card: { picture, title, word, isOld } }: { card: CardView }) {
  return (
    <>
      <Picture name={picture} isOld={isOld} className={styles.tilePicture} />
      <strong className={styles.tileTitle}>{title}</strong>{' '}
      <Word word={word} />
    </>
  );
}

/** "En corto": only what the card says as a fact. */
export function CardShort({ card: { picture, line, word, isOld, calls }, asOf, facts }: { card: CardView; asOf: string; facts: AlertFacts }) {
  return (
    <div className={styles.short}>
      <Picture name={picture} isOld={isOld} className={`${styles.picture} ${calls ? styles.small : ''}`} />
      <Word word={word} />
      <p className={styles.line}>{line}</p>
      <CardCalls calls={calls} facts={facts} />
      <p className={styles.asOf}>Explicación del {asOf}</p>
    </div>
  );
}

/** The calls of a card that asks for one, when no warning over it brings them. */
export function CardCalls({ calls, facts }: Pick<CardView, 'calls'> & { facts: AlertFacts }) {
  return calls && <Calls hasEmergency hasDoctor={calls === 'BOTH'} summary={facts} />;
}

/** The tone in words, with a mark. Status is about pills and results: its check is read aloud as "tomada". */
function Word({ word }: Pick<CardView, 'word'>) {
  if (!word) return null;
  const Mark = word.tone === 'urgent' ? Triangle : Check;
  return (
    <span className={day.status} data-tone={word.tone}>
      <Mark aria-hidden="true" weight={word.tone === 'urgent' ? 'fill' : 'bold'} className={day.mark} />
      <span>{word.text}</span>
    </span>
  );
}

/** One page of "Saber más". */
export function CardPage({ blocks, today }: { blocks: Block[]; today: string | undefined }) {
  return <div className={styles.page}>{blocks.map((block, index) => <CardBlock key={index} block={block} today={today} />)}</div>;
}

function CardBlock({ block, today }: { block: Block; today: string | undefined }) {
  switch (block.kind) {
    case 'TEXT':
      return <p className={styles.text}>{block.text}</p>;
    case 'ITEM':
      return (
        <div className={styles.item} data-food={block.food ?? undefined}>
          {block.food ? <FoodMark kind={block.food} className={styles.itemPicture} />
            : <Picture name={block.picture} isOld={block.isOld} className={styles.itemPicture} />}
          <p><strong>{block.label}</strong>{block.text && <> <span>{block.text}</span></>}</p>
        </div>
      );
    case 'POINTS':
      return (
        <div className={styles.points} data-group={block.group}>
          <h3>{block.title}</h3>
          <ul aria-label={block.title}>
            {block.texts.map((text, index) => (
              <li key={index}><span className={styles.sign} aria-hidden="true">{block.mark}</span><span>{text}</span></li>
            ))}
          </ul>
        </div>
      );
    case 'CHART':
      return (
        <div className={styles.chart} data-small={block.isSmall || undefined}>
          <h3>{block.title}{block.unit && <span> {block.unit}</span>}</h3>
          {block.series ? (
            <TrendChart title={block.title} series={block.series} limit={block.series.limit} marks={block.marks} today={today} lower={block.lower} hasList={false} />
          ) : <p className={styles.text}>{block.problem}</p>}
          {block.otherMarks.length > 0 && <ul>{block.otherMarks.map((mark, index) => <li key={index}>{mark}</li>)}</ul>}
        </div>
      );
    case 'RESULTS':
      return (
        <div className={styles.results}>
          {!block.isUnder && <h3>{block.title}{block.unit && <span> {block.unit}</span>}</h3>}
          <ul aria-label={`Resultados de ${block.title}`}>{block.texts.map((text, index) => <li key={index}>{text}</li>)}</ul>
        </div>
      );
  }
}
