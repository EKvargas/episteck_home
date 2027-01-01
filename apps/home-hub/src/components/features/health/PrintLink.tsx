import Link from 'next/link';
import type { ReactNode } from 'react';
import { printPath, type SheetName } from './health-format';
import styles from './print.module.css';

/** From a screen to its sheet on paper. */
export function PrintLink({ sheet, person, className = '', children }: {
  sheet: SheetName; person: string | null; className?: string; children: ReactNode;
}) {
  return <Link className={`${styles.link} ${className}`} href={printPath(sheet, person)} prefetch={false}>{children}</Link>;
}
