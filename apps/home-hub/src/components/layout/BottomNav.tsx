'use client';
import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useOptionalAppContext } from '@/components/providers/AppProvider';
import styles from './Navigation.module.css';
import { House, Heartbeat, Gear, ForkKnife, Brain, Wallet } from '@phosphor-icons/react';

const navLinks = [
  { href: '/', label: 'Inicio', Icon: House },
  { href: '/finance', label: 'Finanzas', Icon: Wallet },
  { href: '/memory', label: 'Memoria', Icon: Brain },
  { href: '/nutrition', label: 'Nutrición', Icon: ForkKnife },
  { href: '/health', label: 'Salud', Icon: Heartbeat },
  { href: '/settings/appearance', label: 'Ajustes', Icon: Gear },
];

export function BottomNav({ showFinance }: { showFinance: boolean }) {
  const route = usePathname().replace(/\/+$/, '') || '/';
  const context = useOptionalAppContext();

  return (
    <div className={styles.mobileNav}>
      {navLinks.filter((link) => showFinance || link.href !== '/finance').map(link => {
        const isNutrition = link.href === '/nutrition';
        const path = isNutrition && context?.environment === 'LIVE' ? '/nutrition/hoy' : link.href;
        const isActive = route === link.href || (isNutrition && route.startsWith('/nutrition/'));
        
        return (
          <Link 
            key={link.href}
            href={context ? `${path}?person=${encodeURIComponent(context.activeContext.personId)}` : path}
            // These read private data when they are rendered, so only opening them may do it.
            prefetch={isNutrition || path === '/' || path === '/finance' ? false : undefined}
            className={`${styles.mobileNavItem} ${isActive ? styles.mobileNavItemActive : ''}`}
            aria-current={route === path ? 'page' : isActive ? 'location' : undefined}
          >
            <link.Icon size={24} weight={isActive ? "fill" : "regular"} />
            <span>{link.label}</span>
          </Link>
        );
      })}
    </div>
  );
}
