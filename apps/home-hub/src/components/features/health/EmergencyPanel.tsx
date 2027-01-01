import { RetryButton } from '../nutrition/RetryButton';
import type { EmergencyModel, Fact } from './emergency-model';
import { InnerTabs } from './InnerTabs';
import { PrintLink } from './PrintLink';
import { Status } from './Status';
import type { AlertFacts } from './today-model';
import { Calls } from './UrgentBanner';
import segments from './segments.module.css';
import day from './TodayPanel.module.css';
import styles from './EmergencyPanel.module.css';

/** The sheet for a stranger in a hurry: the calls, then what is asked for first. A fact that nobody knows says so. */
export function EmergencyPanel({ sheet, facts, person }: { sheet: EmergencyModel; facts: AlertFacts; person: string | null }) {
  const { name, pills, tests, signed, isRead } = sheet;
  return (
    <div className={styles.sheet} data-testid="emergency-sheet">
      <div className={styles.top}>
        <h2 className={styles.name}>{name}</h2>
        <PrintLink sheet="urgencias" person={person} className={styles.print}>Imprimir<span className="visually-hidden"> esta hoja</span></PrintLink>
      </div>
      <Calls hasEmergency summary={facts} />
      <InnerTabs
        name="ficha" label="Hoja de urgencias" className={`${segments.segments} ${styles.tabs}`} value="datos"
        tabs={[
          { id: 'datos', label: 'Datos', panel: <Facts facts={sheet.facts} signed={signed} /> },
          { id: 'cuidados', label: 'Cuidados', panel: <Facts facts={sheet.care} signed={signed} /> },
          {
            id: 'pastillas', label: 'Pastillas',
            panel: (
              <Rows label="Pastillas" problem={pills.problem}>
                {pills.rows.map((pill, index) => (
                  <li key={index}><span><strong>{pill.name}</strong> {pill.dose}</span> <span className={styles.when}>{pill.when}</span></li>
                ))}
              </Rows>
            ),
          },
          {
            id: 'examenes', label: 'Exámenes',
            panel: (
              <Rows label="Exámenes" problem={tests.problem}>
                {tests.rows.map((test, index) => (
                  <li key={index}>
                    <span>{test.title} <strong>{test.value}</strong></span>{' '}
                    <span className={styles.when}>{test.on}</span>
                    {test.word && <Status word={test.word} />}
                    {test.open && <>{' '}<Status word={test.open} /></>}
                  </li>
                ))}
              </Rows>
            ),
          },
        ]}
      />
      {!isRead && <RetryButton className={day.action} holds />}
    </div>
  );
}

/** `signed` is about these facts only: the pills and the tests come from other records. */
function Facts({ facts, signed }: { facts: Fact[]; signed: string | null }) {
  return (
    <div className={`${day.card} ${styles.facts}`}>
      <dl>
        {facts.map(({ title, lines, isKnown, gap }) => (
          <div key={title}>
            <dt>{title}</dt>
            {lines.map((line, index) => <dd key={index} data-unknown={!isKnown || undefined}>{line}</dd>)}
            {gap && <dd data-unknown>{gap}</dd>}
          </div>
        ))}
      </dl>
      {signed && <p className={styles.signed}>{signed}</p>}
    </div>
  );
}

function Rows({ label, problem, children }: { label: string; problem: string | null; children: React.ReactNode[] }) {
  return (
    <div className={`${day.card} ${styles.rows}`}>
      {problem && <p className={styles.problem}>{problem}</p>}
      {children.length > 0 && <ul aria-label={label}>{children}</ul>}
    </div>
  );
}
