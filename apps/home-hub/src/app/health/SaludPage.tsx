import { Suspense, type ComponentType } from 'react';
import { saludTabs, type SaludView } from '@/components/features/health/health-format';
import { PanelMessage } from '@/components/features/health/PanelMessage';
import { SaludTabs } from '@/components/features/health/SaludTabs';
import { SERVER_CONFIGURATION } from '@/integration/state/Environment.server';
import type { LivePanelProps, SearchParams } from './SaludPanel';

/**
 * One tab of Salud as a page, or a screen under it, which has no tabs of its own (`hasTabs`).
 * `opens` are the parameters that say what is open in it.
 */
export async function SaludPage({ view, searchParams, opens = [], hasTabs = true, Panel }: {
  view: SaludView;
  searchParams: Promise<SearchParams>;
  opens?: string[];
  hasTabs?: boolean;
  Panel: ComponentType<LivePanelProps>;
}) {
  if (SERVER_CONFIGURATION.mode === 'MOCK') return <PanelMessage view={view} kind="NOT_CONFIGURED" signInHref="" />;

  const params = await searchParams;
  return (
    // Keyed on the raw selector so one person's panel can never paint under another's name, and on what
    // is open so that a tap shows at once that something is coming.
    <Suspense
      key={JSON.stringify(['person', ...opens].map((name) => params[name] ?? null))}
      fallback={
        <>
          {hasTabs && <SaludTabs view={view} tabs={saludTabs({ sections: [] })} />}
          <PanelMessage view={view} kind="LOADING" signInHref="" />
        </>
      }
    >
      <Panel searchParams={params} />
    </Suspense>
  );
}
