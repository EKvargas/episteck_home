import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './SubHeader.module.css';

/** The first line of a screen that opened from another one of the same tab: the way back, what it is with a `note` under it, and a fact. */
export function SubHeader({ back, title, note, children }: { back: { label: string; href: string }; title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className={styles.row}>
      <Link className={styles.back} href={back.href} prefetch={false}>
        <span aria-hidden="true">‹ </span><span>{back.label}</span>
      </Link>
      <div className={styles.middle}>
        <h2 className={styles.title}>{title}</h2>
        {note && <p className={styles.note}>{note}</p>}
      </div>
      <p className={styles.fact}>{children}</p>
    </div>
  );
}
