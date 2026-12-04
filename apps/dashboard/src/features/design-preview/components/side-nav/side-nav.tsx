import type { ReactNode } from 'react';
import type { View } from '../../state/mock-store.ts';
import { DiaryIcon, LibraryIcon, SettingsIcon, SummaryIcon } from '../icons/icons.tsx';
import styles from './side-nav.module.css';

const ITEMS: { view: View; label: string; icon: ReactNode }[] = [
  { view: 'diary', label: 'Diario', icon: <DiaryIcon /> },
  { view: 'library', label: 'Biblioteca', icon: <LibraryIcon /> },
  { view: 'summary', label: 'Resumen', icon: <SummaryIcon /> },
  { view: 'settings', label: 'Configuración', icon: <SettingsIcon /> },
];

interface SideNavProps {
  view: View;
  onNavigate: (view: View) => void;
}

export function SideNav({ view, onNavigate }: SideNavProps) {
  return (
    <nav aria-label="Principal" className={styles.nav}>
      <div className={styles.brand}>Balance</div>
      <div className={styles.items}>
        {ITEMS.map((item) => (
          <button
            key={item.view}
            type="button"
            aria-current={item.view === view ? 'page' : undefined}
            className={item.view === view ? `${styles.item} ${styles.itemActive}` : styles.item}
            onClick={() => onNavigate(item.view)}
          >
            {item.icon}
            <span className={styles.itemLabel}>{item.label}</span>
          </button>
        ))}
      </div>
      <div className={styles.spacer} />
      <div className={styles.status}>
        <span aria-hidden="true" className={styles.statusDot} />
        Datos de ejemplo · sin sincronizar
      </div>
    </nav>
  );
}
