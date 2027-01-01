'use client';
import { Printer } from '@phosphor-icons/react';

/** The printer of the browser. What comes out is decided by print.module.css. */
export function PrintButton({ className }: { className: string }) {
  return (
    <button type="button" className={className} data-main-button onClick={() => window.print()}>
      <Printer aria-hidden="true" weight="bold" size={20} />
      <span>Imprimir esta hoja</span>
    </button>
  );
}
