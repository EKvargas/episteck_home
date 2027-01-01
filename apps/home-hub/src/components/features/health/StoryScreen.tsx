'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useAppContext } from '@/components/providers/AppProvider';
import { useAddress } from './address';
import { isIdle } from './fill-flow';
import { InnerTabs } from './InnerTabs';
import { PrintLink } from './PrintLink';
import { hasEntry, NEW_QUESTION, type Entry, type QuestionRecord, type QuestionsPart } from './question-model';
import { QuestionForm } from './QuestionForm';
import { QuestionsPanel } from './QuestionsPanel';
import { cardAt, type CardView } from './story-model';
import { goTo, useStoryKeeper } from './StoryKeeper';
import type { QuestionPage } from './useQuestionFlow';
import fill from './Fill.module.css';
import segments from './segments.module.css';
import sub from './SubHeader.module.css';
import day from './TodayPanel.module.css';
import styles from './StoryPanel.module.css';

/** One card: drawn by the server, opened here. */
export type CardNodes = Pick<CardView, 'number' | 'title' | 'tone'> & { tile: ReactNode; short: ReactNode; calls: ReactNode; pages: ReactNode[] };
export type StoryPage = {
  readAt: string;
  /** For a report that came after the explanation. */
  note: ReactNode;
  cards: CardNodes[];
  /** What La historia says without cards. */
  noCards: ReactNode;
  questions: QuestionsPart;
  ask: QuestionPage;
  emergency: ReactNode;
};

/** Everything of the address that says what is open in a card. */
const CLOSED_CARD = { tarjeta: null, ver: null, hoja: null };
const cardOpen = (number: number) => ({ tarjeta: String(number), ver: 'corto', hoja: '1' });

/**
 * The question that the address opens, or none. An answered one is only read, unless something was written for it
 * before, or somebody is writing: an empty field does not close it.
 */
function questionAt(
  asked: string | null, questions: QuestionsPart, entries: Record<string, Entry>, shown: string | null,
): { id: string; record: QuestionRecord | null } | null {
  if (asked === null) return null;
  if (asked === NEW_QUESTION) return { id: asked, record: null };
  if (questions.kind !== 'READY') return null;
  const isWritten = asked === shown || (entries[asked] !== undefined && hasEntry(entries[asked]));
  const record = [...questions.open, ...(isWritten ? questions.answered : [])].find(({ key }) => key === asked);
  return record ? { id: asked, record } : null;
}

/** The focus goes to the title of what was opened, also from one card to the next, and back to where it was opened from. */
function useFocus(root: RefObject<HTMLElement | null>, opened: string | null) {
  const before = useRef(opened);
  useEffect(() => {
    const left = before.current;
    before.current = opened;
    if (left === opened) return;
    window.scrollTo(0, 0);
    const target = opened === null ? `[data-opens="${CSS.escape(left!)}"]` : '[data-opened]';
    (root.current?.querySelector<HTMLElement>(target) ?? root.current)?.focus({ preventScroll: true });
  }, [root, opened]);
}

/** Entender: the explanation, the questions for the doctor and the emergency sheet, or one card or question of them. */
export function StoryScreen(props: StoryPage) {
  // Back can bring the page as it was read before a save. What is newer stays.
  const [page, setPage] = useState(props);
  if (props.readAt > page.readAt) setPage(props);
  const { note, cards, noCards, questions, ask, emergency } = page;

  const params = useAddress();
  const { check, cameBack } = useAppContext();
  const { entries, save: { flow, unknownId }, shown, showList, readAgain, open, close } = useStoryKeeper();
  const root = useRef<HTMLElement>(null);

  const listAt = questions.kind === 'READY' ? page.readAt : null;
  useLayoutEffect(() => {
    showList(listAt);
    return () => showList(null);
  }, [showList, listAt]);

  const part = params.get('parte');
  const card = part === 'preguntas' || part === 'urgencias' ? undefined : cardAt(cards, params.get('tarjeta'));
  // While nobody knows whether a question was saved, no other one is written: there is one yes at a time.
  const asked = part === 'preguntas' && ask.mayWrite ? questionAt(params.get('pregunta'), questions, entries, shown) : null;
  const question = unknownId === null || asked?.id === unknownId ? asked : null;
  useFocus(root, card ? `card-${card.number}` : question?.id ?? null);

  // Somebody came back to the page, or Back brought a copy of it: others may have saved something meanwhile. Nothing
  // changes under a request, so then this waits for its end. What is written and not saved is lost when a read fails
  // (see PageReadProvider), so nobody asks for one unseen where something is written, or may be while it is read: in an
  // open question. The line with the time says how old the list is then.
  const isWriting = question !== null || Object.values(entries).some(hasEntry);
  const seenCheck = useRef(cameBack ? null : check);
  useEffect(() => {
    if (seenCheck.current === check || !(isWriting || isIdle(flow))) return;
    seenCheck.current = check;
    if (!isWriting) readAgain();
  }, [check, flow, isWriting, readAgain]);

  return (
    <section ref={root} tabIndex={-1} lang="es" aria-label="Entender" className={`${day.day} ${styles.screen}`} data-testid="salud-story">
      {card ? (
        <OpenCard card={card} count={cards.length} note={note} onClose={() => close(CLOSED_CARD)} />
      ) : question ? (
        <QuestionForm key={question.id} {...question} page={ask} onClose={() => close({ pregunta: null })} />
      ) : (
        <InnerTabs
          name="parte" label="Entender" className={`${segments.segments} ${styles.parts}`} value="historia"
          tabs={[
            {
              id: 'historia', label: 'La historia',
              panel: cards.length === 0 ? noCards : (
                <>
                  {note}
                  <Tiles cards={cards} onOpen={(number) => open(cardOpen(number))} />
                  <PrintLink sheet="tarjetas" person={ask.person} className={styles.print}>Imprimir las tarjetas</PrintLink>
                </>
              ),
            },
            { id: 'preguntas', label: 'Preguntas', panel: <QuestionsPanel questions={questions} page={ask} onOpen={(id) => open({ pregunta: id })} /> },
            { id: 'urgencias', label: 'Urgencias', panel: emergency },
          ]}
        />
      )}
    </section>
  );
}

function Tiles({ cards, onOpen }: { cards: CardNodes[]; onOpen: (number: number) => void }) {
  return (
    <ul className={styles.tiles} aria-label="La historia">
      {cards.map(({ number, tone, tile }) => (
        <li key={number}>
          <button type="button" className={styles.tile} data-tone={tone} data-opens={`card-${number}`} onClick={() => onOpen(number)}>{tile}</button>
        </li>
      ))}
    </ul>
  );
}

function OpenCard({ card, count, note, onClose }: { card: CardNodes; count: number; note: ReactNode; onClose: () => void }) {
  const { number, title, tone, short, calls, pages } = card;
  const more = pages.length > 1 ? (
    <InnerTabs
      name="hoja" label="Páginas" className={styles.pages} value="1"
      tabs={pages.map((panel, index) => ({ id: String(index + 1), label: <><span className="visually-hidden">Página </span>{index + 1}</>, panel }))}
    />
  ) : pages[0];
  const titled = (content: ReactNode) => (
    <div className={`${day.card} ${styles.card}`} data-tone={tone}>
      <h2 className={styles.title} tabIndex={-1} data-opened>{title}</h2>
      {content}
    </div>
  );
  const move = (label: string, sign: string, to: number) => (
    <button type="button" className={fill.side} aria-label={label} disabled={to < 1 || to > count} onClick={() => goTo(cardOpen(to))}>
      <span aria-hidden="true">{sign}</span>
    </button>
  );
  return (
    <article className={styles.open} aria-label={title} data-testid="story-card">
      <button type="button" className={`${sub.back} ${styles.back}`} onClick={onClose}>
        <span aria-hidden="true">‹ </span><span>Todas</span>
      </button>
      {note}
      {/* A new card begins with its own tabs, so nothing of the one before stays. */}
      {pages.length === 0 ? titled(short) : (
        <InnerTabs
          key={number} name="ver" label="Cuánto contar" className={`${segments.segments} ${styles.parts}`} value="corto"
          tabs={[{ id: 'corto', label: 'En corto', panel: titled(short) }, { id: 'mas', label: 'Saber más', panel: titled(<>{calls}{more}</>) }]}
        />
      )}
      <div className={`${day.foot} ${styles.foot}`}>
        {move('Tarjeta anterior', '‹', number - 1)}
        <p role="status">{number} de {count}<span className="visually-hidden">: {title}</span></p>
        {move('Tarjeta siguiente', '›', number + 1)}
      </div>
    </article>
  );
}
