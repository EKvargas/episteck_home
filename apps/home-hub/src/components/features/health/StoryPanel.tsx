import { RetryButton } from '../nutrition/RetryButton';
import type { EmergencyModel } from './emergency-model';
import { EmergencyPanel } from './EmergencyPanel';
import type { QuestionsPart } from './question-model';
import type { StoryModel } from './story-model';
import { CardCalls, CardPage, CardShort, CardTile } from './StoryCard';
import { StoryScreen } from './StoryScreen';
import type { QuestionPage } from './useQuestionFlow';
import day from './TodayPanel.module.css';
import styles from './StoryPanel.module.css';

/** Entender with everything it can open, drawn here, so that a tap needs no request. */
export function StoryPanel({ story, questions, emergency, ask, readAt }: {
  story: StoryModel; questions: QuestionsPart; emergency: EmergencyModel; ask: QuestionPage; readAt: string;
}) {
  const { facts } = ask;
  const today = facts.today?.date;
  const isStory = story.kind === 'STORY';
  return (
    <StoryScreen
      readAt={readAt}
      note={isStory && story.note && <p className={styles.note}>{story.note}</p>}
      cards={isStory ? story.cards.map((card) => ({
        number: card.number, title: card.title, tone: card.tone,
        tile: <CardTile card={card} />,
        short: <CardShort card={card} asOf={story.asOf} facts={facts} />,
        calls: <CardCalls calls={card.calls} facts={facts} />,
        pages: card.pages.map((blocks, index) => <CardPage key={index} blocks={blocks} today={today} />),
      })) : []}
      noCards={story.kind === 'UNREADABLE' ? (
        <div className={`${day.card} ${day.message}`} role="alert">
          <p>No se pudo leer la explicación. Inténtalo de nuevo.</p>
          <RetryButton className={day.action} holds />
        </div>
      ) : <p className={day.card}>Todavía no hay una explicación. Se prepara en el chat con Olin.</p>}
      questions={questions}
      ask={ask}
      emergency={<EmergencyPanel sheet={emergency} facts={facts} person={ask.person} />}
    />
  );
}
