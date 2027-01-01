'use client';

import { useState } from 'react';
import styles from './VisitsPanel.module.css';

/** A long note: its start, and all of it in the same place on a tap. */
export function NoteText({ text, short }: { text: string; short: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <p className={styles.text}>{open ? text : short}</p>
      <button type="button" className={styles.toggle} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Leer menos' : 'Leer todo'}
      </button>
    </>
  );
}
