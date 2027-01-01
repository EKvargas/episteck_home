'use client';

import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { changeAddress, useAddress } from './address';
import styles from './InnerTabs.module.css';

export type InnerTab = { id: string; label: ReactNode; panel: ReactNode };

/** The tab that is open: the one of the address, or else the one that opens without it. */
export const openOf = <Tab extends { id: string }>(tabs: Tab[], chosen: string | null, value: string | null): Tab | undefined => (
  tabs.find((tab) => tab.id === chosen) ?? tabs.find((tab) => tab.id === value)
);

const STEPS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** The arrow keys, Home and End move the focus; Enter or a tap chooses, because each choice is a step in the history. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const at = tabs.indexOf(document.activeElement as HTMLElement);
  const step = STEPS[event.key];
  const next = event.key === 'Home' ? 0
    : event.key === 'End' ? tabs.length - 1
      : step && at >= 0 ? (at + step + tabs.length) % tabs.length : null;
  if (next === null) return;
  event.preventDefault();
  tabs[next].focus();
}

/**
 * Opens a tab as a tap on it does. The first choice is one step in the history and later ones replace it, so the
 * phone's Back button always returns to how the screen started.
 */
export function openTab(name: string, tabId: string) {
  const next = new URLSearchParams(window.location.search);
  const isFirst = !next.has(name);
  next.set(name, tabId);
  changeAddress(next, isFirst ? 'pushState' : 'replaceState');
}

/**
 * Tabs inside one screen: everything they show is already here, so a change asks the server for nothing.
 * The choice is the URL parameter `name`, so a link can open it. `value` is the tab that is open without
 * that parameter, or null for none. `className` goes on the wrapper; the screen draws the tabs and the
 * panel through their roles.
 */
export function InnerTabs({ name, label, tabs, value, className = '' }: {
  name: string;
  /** What the group is called when it is read aloud. */
  label: string;
  tabs: InnerTab[];
  value: string | null;
  className?: string;
}) {
  const params = useAddress();
  const id = useId();
  const open = openOf(tabs, params.get(name), value);

  return (
    <div className={`${styles.inner} ${className}`}>
      <div role="tablist" aria-label={label} onKeyDown={moveFocus}>
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${id}-${tab.id}`}
            aria-selected={tab === open}
            aria-controls={tab === open ? `${id}-panel` : undefined}
            tabIndex={tab === open || (!open && index === 0) ? 0 : -1}
            onClick={() => { if (tab !== open) openTab(name, tab.id); }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {open && (
        <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${open.id}`} tabIndex={0}>
          {open.panel}
        </div>
      )}
    </div>
  );
}
