import { unstable_rethrow } from 'next/navigation';
import { FinanceAnswer } from '@/components/features/finance/FinanceAnswer';
import { FinanceState, type FinanceStateKind } from '@/components/features/finance/FinanceStates';
import { FinanceTabs } from '@/components/features/finance/FinanceTabs';
import type { FinanceTab } from '@/components/features/finance/finance-view';
import { panelError } from '@/components/features/nutrition/panel-error';
import type { FinanceDashboard } from '@/integration/finance/finance-contract';
import { readFinanceDashboard } from '@/integration/finance/finance.server';
import { getBootstrapForRequest } from '@/integration/home/bootstrap.server';
import type { SafeUIErrorCode } from '@/integration/state/SafeUIErrorCode';
import { SERVER_CONFIGURATION } from '@/integration/state/Environment.server';

/** `viewerId` is whom the answer is for, once the server knows who asks. */
type Resolved =
  | { kind: 'READY'; viewerId: string; data: FinanceDashboard }
  | { kind: Exclude<FinanceStateKind, 'LOADING'>; viewerId?: string };

/** Exactly one line per render, fixed vocabulary only: never a name, an id, an amount or a date. */
function logOutcome(outcome: Resolved['kind']) {
  console.info(`finance.dashboard outcome=${outcome}`);
}

function failed(code: SafeUIErrorCode | undefined, viewerId?: string): Resolved {
  const kind = panelError(code);
  // A payload that was refused is, for the reader, a service that does not answer.
  return { kind: kind === 'INVALID' ? 'UNAVAILABLE' : kind, viewerId };
}

async function resolvePanel(): Promise<Resolved> {
  if (SERVER_CONFIGURATION.mode === 'MOCK') return { kind: 'NOT_CONFIGURED' };
  const bootstrap = await getBootstrapForRequest();
  if (bootstrap.delivery !== 'READY' || !bootstrap.data) return failed(bootstrap.errorCode);
  const viewerId = bootstrap.data.viewer.personId;
  // Before any delegation: for anybody else nothing is minted and Finance is asked for nothing.
  if (!SERVER_CONFIGURATION.financePersonIds.includes(viewerId)) return { kind: 'DENIED', viewerId };
  const dashboard = await readFinanceDashboard();
  if (dashboard.delivery !== 'READY' || !dashboard.data) return failed(dashboard.errorCode, viewerId);
  return { kind: 'READY', viewerId, data: dashboard.data };
}

export async function LiveFinancePanel({ initialTab }: { initialTab: FinanceTab }) {
  let resolved: Resolved;
  try {
    resolved = await resolvePanel();
  } catch (error) {
    unstable_rethrow(error);
    resolved = { kind: 'UNAVAILABLE' };
  }
  logOutcome(resolved.kind);
  const answer = resolved.kind === 'READY'
    ? <FinanceTabs data={resolved.data} initialTab={initialTab} updatedAt={resolved.data.lastSyncAt} />
    : <FinanceState kind={resolved.kind} signInHref={new URL('/login', SERVER_CONFIGURATION.publicOrigin).toString()} />;
  // Without a viewer there is nobody's answer to guard: no session, no service, no real data.
  return resolved.viewerId === undefined ? answer : <FinanceAnswer viewerId={resolved.viewerId}>{answer}</FinanceAnswer>;
}
