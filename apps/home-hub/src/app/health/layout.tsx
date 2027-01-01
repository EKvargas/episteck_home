import type { ReactNode } from 'react';
import styles from './page.module.css';

/** The frame of every Salud screen: one phone-wide column between the top and the app's own bar. */
export default function SaludLayout({ children }: { children: ReactNode }) {
  return <div lang="es" className={styles.canvas}>{children}</div>;
}
