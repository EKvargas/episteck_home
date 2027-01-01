'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { useAppContext } from '@/components/providers/AppProvider';
import { usePageRead } from '@/components/providers/PageReadProvider';
import { useChoiceKeeper } from './ChoiceKeeper';
import { ChoiceForm, ChoiceSections } from './ChoiceForm';
import type { Choice } from './profile-choice-model';
import { useOpened, type ChoicePage } from './useChoiceFlow';

/** The form of "Perfil" on one read of what is set: which of the three a person has, for Nutrición and Salud at once. */
export function ProfileChoice({ page }: { page: ChoicePage }) {
  const { read } = usePageRead();
  const { check, cameBack } = useAppContext();
  const { entered, step, take, change, review, message, problem, list, setList } = useChoiceKeeper();
  const opened = useOpened(page);
  const choice = entered ?? opened;

  useLayoutEffect(() => take(page), [take, page]);
  const seenCheck = useRef(cameBack ? null : check);
  useEffect(() => {
    // Somebody came back to the page, or Back brought an old copy: what is set may be another profile by now.
    if (seenCheck.current === check || step.at !== 'FORM') return;
    seenCheck.current = check;
    read();
  });

  // The review and what comes after it are shown by the keeper.
  if (!choice || 'draft' in step) return null;
  const onChange = (part: Partial<Choice>) => change({ ...choice, ...part }, part);
  if (list === 'OPEN') return <ChoiceSections choice={choice} onChange={onChange} onDone={() => setList('CLOSED')} />;
  return (
    <ChoiceForm
      page={page} choice={choice} problem={problem} message={message} isPreparing={step.at === 'PREPARING'} isBack={list === 'CLOSED'}
      onChange={onChange} onReview={() => review(choice)} onOpenList={() => setList('OPEN')}
    />
  );
}
