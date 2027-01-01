import type { FillRead, NoDay } from '../../../integration/health/health-contract.ts';

// The days that an open form has: the one its page gave it, and the ones it read itself. Pure.

/** Why there is no form: what its page shows then, too. */
export type NoForm = 'VIEW_ONLY' | 'DENIED' | 'SESSION';
/** What one read of an open form brought. */
export type DayAnswer = { page: FillRead } | { instead: NoForm } | { unread: NoDay };

/** What an open form has from its own reads, which are counted: a read that began first may get there last. */
export type DayRead = {
  /** The day of the last read that brought one, and when the day of the page was read, over which it was asked for. */
  page: FillRead | null;
  over: string | null;
  pageOf: number;
  /** Why there is no form, or null, by the last read that said so or brought a day. */
  instead: NoForm | null;
  formOf: number;
  /** The last read that brought neither. */
  unread: { number: number; why: NoDay } | null;
};
export const NOT_READ: DayRead = { page: null, over: null, pageOf: 0, instead: null, formOf: 0, unread: null };

/** The same with the answer to read `number`. `over`: when the day was read that the page had given the form at its begin. */
export function withAnswer(before: DayRead, number: number, answer: DayAnswer, over: string): DayRead {
  if ('unread' in answer) {
    return number > (before.unread?.number ?? 0) ? { ...before, unread: { number, why: answer.unread } } : before;
  }
  const isLast = number > before.formOf;
  return {
    ...before,
    ...('page' in answer && number > before.pageOf ? { page: answer.page, over, pageOf: number } : {}),
    ...(isLast ? { instead: 'instead' in answer ? answer.instead : null, formOf: number } : {}),
  };
}

/**
 * The newer one of the day that the page gave and the last own one. A read that was asked for over this very page is newer
 * than it. Only for a page that came meanwhile the clock of the Hub has to say: somebody may have set it back, and then a
 * good answer would be thrown away.
 */
export function dayShown<Given extends FillRead>(given: Given, { page, over }: DayRead): Given | FillRead {
  return page && (over === given.readAt || page.readAt > given.readAt) ? page : given;
}

/** Why the last read failed. `late`: its number. One that had no answer at all is a service that does not answer. */
export function whyUnread({ unread }: DayRead, late: number): NoDay {
  return unread?.number === late ? unread.why : 'UNAVAILABLE';
}
