'use client';
import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useOptionalAppContext } from '@/components/providers/AppProvider';
import { House, Heartbeat, ForkKnife, Gear, Calendar, Brain, Wallet } from '@phosphor-icons/react';
import styles from './Navigation.module.css';

export function Sidebar({ isCollapsed, showFinance }: { isCollapsed?: boolean; showFinance: boolean }) {
  const route = usePathname().replace(/\/+$/, '') || '/';
  const context = useOptionalAppContext();

  const getLinks = () => {
    return [
      { path: '/', label: 'Inicio', icon: <House weight="fill" size={20} /> },
      ...(showFinance ? [{ path: '/finance', label: 'Finanzas', icon: <Wallet size={20} /> }] : []),
      { path: '/memory', label: 'Memoria', icon: <Brain size={20} /> },
      { path: '/nutrition', label: 'Nutrición', icon: <ForkKnife size={20} /> },
      { path: '/health', label: 'Salud', icon: <Heartbeat size={20} /> },
      { path: '/calendar', label: 'Calendario', icon: <Calendar size={20} /> },
      { path: '/settings/appearance', label: 'Ajustes', icon: <Gear size={20} /> },
    ];
  };

  const links = getLinks();

  return (
    <ul className={styles.navList}>
      {links.map((link) => {
        const isNutrition = link.path === '/nutrition';
        const path = isNutrition && context?.environment === 'LIVE' ? '/nutrition/hoy' : link.path;
        // Areas with live pages below them: active on each of those.
        const isArea = isNutrition || link.path === '/health';
        const isActive = route === link.path || (isArea && route.startsWith(`${link.path}/`));
        return (
          <li key={link.path}>
            <Link 
              href={context ? `${path}?person=${encodeURIComponent(context.activeContext.personId)}` : path}
              // These read private data when they are rendered, so only opening them may do it.
              prefetch={isArea || path === '/' || path === '/finance' ? false : undefined}
              aria-label={isCollapsed ? link.label : undefined}
              aria-current={route === path ? 'page' : isActive ? 'location' : undefined}
              className={`${styles.navItem} ${isActive ? styles.navItemActive : ''}`}
            >
              {link.icon}
              {!isCollapsed && <span>{link.label}</span>}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
