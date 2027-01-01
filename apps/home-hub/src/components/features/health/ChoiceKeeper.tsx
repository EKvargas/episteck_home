'use client';

import { useRouter } from 'next/navigation';
import { createContext, useContext, type ReactNode } from 'react';
import { useAppContext } from '@/components/providers/AppProvider';
import { canCorrect, riskOf } from './choice-flow';
import { LEAVE } from './choice-messages';
import { ChoiceReview, ChoiceSaved } from './ChoiceReview';
import { LeaveQuestion } from './FillKeeper';
import { saludPath } from './health-format';
import { LeavingProvider } from './leaving';
import { useChoiceFlow, type ChoiceFlowState } from './useChoiceFlow';
import { useLeaveGuard } from './useLeaveGuard';
import styles from './ProfileChoice.module.css';

const KeeperContext = createContext<ChoiceFlowState | null>(null);

/**
 * What somebody chooses in "Perfil", while the page is open: in memory only, because phones are shared. It is around the
 * read of the profile. The form is inside that read, and what was entered is there again after one that failed. The review
 * and what comes after it need no read, so they stay on the screen whatever a new one says.
 */
export function ChoiceKeeper({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { isHidden } = useAppContext();
  const flow = useChoiceFlow();
  const { step, page, list, setList, stop } = flow;
  const draft = 'draft' in step ? step.draft : null;
  const isListOpen = draft === null && list === 'OPEN';
  const isCorrectable = canCorrect(flow);

  const { question, ask, stay, go } = useLeaveGuard({
    risk: () => riskOf(flow, flow.isChanged),
    goBack: () => {
      if (isListOpen) setList('CLOSED');
      else if (isCorrectable) stop();
      return isListOpen || isCorrectable;
    },
    drop: flow.drop,
    showDay: () => router.push(saludPath('/health', page?.person ?? null)),
  });

  return (
    <KeeperContext.Provider value={flow}>
      <LeavingProvider value={ask}>
        <div className={styles.read} hidden={draft !== null}>{children}</div>
        {page && draft && (step.at === 'SAVED' ? <ChoiceSaved page={page} flow={flow} draft={draft} isFound={step.isFound} />
          : <ChoiceReview page={page} flow={flow} draft={draft} onCorrect={isCorrectable ? stop : null} />)}
        {/* An open dialog stops everything else on the screen, so none is open while the page is hidden behind an error. */}
        {question && !isHidden && <LeaveQuestion question={question} words={LEAVE} onStay={stay} onLeave={go} />}
      </LeavingProvider>
    </KeeperContext.Provider>
  );
}

export function useChoiceKeeper(): ChoiceFlowState {
  const keeper = useContext(KeeperContext);
  if (!keeper) throw new Error('useChoiceKeeper must be used within ChoiceKeeper');
  return keeper;
}
