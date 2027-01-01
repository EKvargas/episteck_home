import type { CSSProperties, ReactNode } from 'react';
import { Picture } from './pictures';
import type { Sheet } from './print-model';
import { asksText, VALUES_IN_LINE, type Column, type Part, type Row } from './print-pages';
import { NO_DATA, type StatusWord } from './today-model';
import styles from './print.module.css';

type Of<K extends Row['kind']> = Extract<Row, { kind: K }>;

/** The pages of a sheet: on the screen as they come out of the printer, only smaller. Each one says whose it is and of when. */
export function PrintPages({ sheet }: { sheet: Sheet }) {
  const { title, name, printed, isSmall, pages, again } = sheet;
  return (
    <div className={styles.paper} data-small={isSmall || undefined}>
      {pages.map((parts, index) => (
        <article key={index} className={styles.page} aria-label={`${title}, página ${index + 1} de ${pages.length}`} data-testid="print-page">
          <header className={styles.top}>
            <p className={styles.line}>
              <span>{title}</span>
              {pages.length > 1 && <strong>Página {index + 1} de {pages.length}</strong>}
            </p>
            <h3 className={styles.name}>{name}</h3>
            <p className={styles.line}>{printed}</p>
            {index > 0 && again && <p className={styles.again}>{again}</p>}
          </header>
          {parts.map((part, place) => <PartOnPaper key={place} part={part} />)}
        </article>
      ))}
    </div>
  );
}

function PartOnPaper({ part }: { part: Part }) {
  const { title, problem, notes, rows, isContinued } = part;
  return (
    <section className={styles.part}>
      {title && <h4 className={styles.partTitle}>{title}{isContinued && ' (sigue)'}</h4>}
      {problem && <p className={styles.problem}>{problem}</p>}
      {notes.map((note, index) => <p key={index} className={styles.note}>{note}</p>)}
      {rows.length > 0 && <Rows part={part} />}
    </section>
  );
}

function Rows({ part: { layout, columns, rows } }: { part: Part }) {
  if (layout === 'TABLE') {
    return (
      <table className={styles.table}>
        <colgroup>{columns.map(({ title, width }) => <col key={title} style={{ width: `${width}%` }} />)}</colgroup>
        <thead><tr>{columns.map(({ title }) => <th key={title} scope="col">{title}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <TableRow key={index} row={row} columns={columns} />)}</tbody>
      </table>
    );
  }
  return (
    <ul className={styles.rows} data-layout={layout} style={{ '--lines': Math.ceil(rows.length / 2) } as CSSProperties}>
      {rows.map((row, index) => <li key={index} className={styles.row} data-kind={row.kind}>{itemOf(row)}</li>)}
    </ul>
  );
}

function TableRow({ row, columns }: { row: Row; columns: Column[] }) {
  if (row.kind === 'DAY') {
    return (
      <tr>
        <th scope="row">{row.name}</th>
        {row.cells === null ? <td colSpan={columns.length - 1}>{NO_DATA}</td> : row.cells.map((cell, index) => <td key={index}>{cell}</td>)}
      </tr>
    );
  }
  return row.kind === 'LAB' ? <LabRow row={row} hasLimit={columns.length === 4} /> : null;
}

const LabRow = ({ row: { title, range, limit, values, calls }, hasLimit }: { row: Of<'LAB'>; hasLimit: boolean }) => (
  <tr>
    <th scope="row">{title}</th>
    <td>{range}</td>
    {hasLimit && <td>{limit}</td>}
    <td>
      {/* At the right end, so that the newest of every row is in the same place. */}
      {values.length === 0 ? NO_DATA : (
        <ol className={styles.values} style={{ '--values': VALUES_IN_LINE, '--first': VALUES_IN_LINE - values.length + 1 } as CSSProperties}>
          {values.map((value, index) => (
            <li key={index}>
              <strong>{value.text}</strong> <small>{value.on}</small>{value.range && <> <small>{value.range}</small></>}{value.call && <> <b>{value.call}</b></>}
            </li>
          ))}
        </ol>
      )}
      {calls.map((call, index) => <p key={index} className={styles.call}>{call}</p>)}
    </td>
  </tr>
);

/** A row of a list. Those of a table are in `TableRow`. */
function itemOf(row: Row): ReactNode {
  switch (row.kind) {
    case 'CARD': return <Card row={row} />;
    case 'FACT':
      return (
        <>
          <h5 className={styles.factTitle}>{row.title}</h5>
          {row.isList
            ? <ul>{row.lines.map((line, index) => <li key={index} className={styles.fact}>{line}</li>)}</ul>
            : row.lines.map((line, index) => <p key={index} className={styles.fact} data-unknown={!row.isKnown || undefined}>{line}</p>)}
          {row.gap && <p className={styles.fact} data-unknown>{row.gap}</p>}
        </>
      );
    case 'PILL': return <Ends left={<><strong>{row.name}</strong> {row.dose}</>} right={row.when} />;
    case 'TEST':
      return (
        <>
          <Ends left={<>{row.title} <strong>{row.value}</strong></>} right={row.on} />
          {[row.word, row.open].map((word, index) => word && <Word key={index} word={word} />)}
        </>
      );
    case 'NOTED': return <><strong>{row.title}</strong> {row.text}</>;
    case 'QUESTION': return <>{row.visit && <><strong>{row.visit}</strong> </>}{row.text}{row.asks && <> <small>{asksText(row)}</small></>}</>;
    default: return null;
  }
}

/** The heading is the title, so its level is the one under the sheet: the cards have no part title over them. */
const Card = ({ row: { picture, title, line, tone, word, isOld } }: { row: Of<'CARD'> }) => (
  <div className={styles.card} data-tone={tone}>
    <div className={styles.cardTop}>
      <Picture name={picture} isOld={isOld} className={styles.picture} />
      <div>
        <h4 className={styles.cardTitle}>{title}</h4>
        {word && <p className={styles.cardWord}>{word.text}</p>}
      </div>
    </div>
    <p className={styles.cardLine}>{line}</p>
  </div>
);

const Ends = ({ left, right }: { left: ReactNode; right: string }) => (
  <p className={styles.ends}><span>{left}</span> <span>{right}</span></p>
);

/** Without its color the frame is what makes a call stand out, and the word says it. */
const Word = ({ word: { tone, text } }: { word: StatusWord }) => <p className={styles.word}><span data-tone={tone}>{text}</span></p>;
