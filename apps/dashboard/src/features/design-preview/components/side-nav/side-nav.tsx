import { Button } from '@base-ui/react/button';
import type { ReactNode } from 'react';
import type { RemotePersistenceState } from '../../../food-log/services/remote-food-log-repository.ts';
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
  sync?: RemotePersistenceState;
  notice?: string | null;
}

function syncLabel(sync: RemotePersistenceState): string {
  const pending = sync.pending ? ` · ${sync.pending} ${sync.pending === 1 ? 'pendiente' : 'pendientes'}` : '';
  switch (sync.phase) {
    case 'synced': return 'Sincronizado';
    case 'offline': return `Sin conexión${pending}`;
    case 'error': return sync.partial ? `Datos incompletos${pending}` : `Error de sincronización${pending}`;
    case 'connecting': return `Conectando…${pending}`;
    case 'syncing': return `Sincronizando…${pending}`;
  }
}

export function SideNav({ view, onNavigate, sync, notice }: SideNavProps) {
  return (
    <nav aria-label="Principal" className={styles.nav}>
      <div className={styles.brand}>
        Balance
        {sync ? (
          <span className={styles.preview} role="status" data-sync-phase={sync.phase} data-sync-pending={sync.pending}>
            {syncLabel(sync)}
          </span>
        ) : <span className={styles.preview}>Vista previa · Datos de ejemplo</span>}
      </div>
      <div className={styles.items}>
        {ITEMS.map((item) => (
          <Button
            key={item.view}
            type="button"
            aria-current={item.view === view ? 'page' : undefined}
            className={item.view === view ? `${styles.item} ${styles.itemActive}` : styles.item}
            onClick={() => onNavigate(item.view)}
          >
            {item.icon}
            <span className={styles.itemLabel}>{item.label}</span>
          </Button>
        ))}
      </div>
      {notice && <p role="alert" className={styles.notice}>{notice}</p>}
    </nav>
  );
}
