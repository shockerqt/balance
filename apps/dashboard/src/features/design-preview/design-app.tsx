import { useLayoutEffect, useState } from 'react';
import { DiaryView } from './components/diary-view/diary-view.tsx';
import { LibraryView } from './components/library-view/library-view.tsx';
import { SettingsView } from './components/settings-view/settings-view.tsx';
import { SideNav } from './components/side-nav/side-nav.tsx';
import { SummaryView } from './components/summary-view/summary-view.tsx';
import { useConnectedDesignStore } from './hooks/use-connected-design-store.ts';
import { useDesignStore } from './hooks/use-design-store.ts';
import type { View } from './state/mock-store.ts';
import type { DesignStyle, ViewProps } from './types.ts';
import type { RemotePersistenceState } from '../food-log/services/remote-food-log-repository.ts';
import ui from './components/primitives/primitives.module.css';
import styles from './design-app.module.css';
import './preview-theme.css';

/** Design preview backed by an in-memory example dataset. */
export function DesignApp() {
  const store = useDesignStore();
  const dispatch: ViewProps['dispatch'] = (action, onAccepted) => {
    store.dispatch(action);
    onAccepted?.();
  };
  return <DesignShell {...store} dispatch={dispatch} />;
}

interface ConnectedDesignProps {
  accessToken: string;
  userId: string;
  onLogout: () => void;
}

export function ConnectedDesignApp({ accessToken, userId, onLogout }: ConnectedDesignProps) {
  const store = useConnectedDesignStore(accessToken, userId);
  return <DesignShell {...store} onLogout={() => { if (store.confirmLeave()) onLogout(); }} />;
}

interface DesignShellProps extends ViewProps {
  scheme: 'light' | 'dark';
  sync?: RemotePersistenceState;
  notice?: string | null;
  onLogout?: () => void;
}

function DesignShell({ state, dispatch, scheme, sync, notice, onLogout }: DesignShellProps) {
  const [view, setView] = useState<View>('diary');
  const [designStyle, setDesignStyle] = useState<DesignStyle>(() =>
    new URLSearchParams(window.location.search).get('estilo') === 'balance' ? 'balance' : 'prototipo',
  );

  // The scrollbar belongs to the document rather than the preview shell.
  useLayoutEffect(() => {
    const { dataset } = document.documentElement;
    dataset.balanceScheme = scheme;
    dataset.balanceStyle = designStyle;
    return () => {
      delete dataset.balanceScheme;
      delete dataset.balanceStyle;
    };
  }, [scheme, designStyle]);

  const changeStyle = (next: DesignStyle) => {
    setDesignStyle(next);
    const url = new URL(window.location.href);
    if (next === 'balance') url.searchParams.set('estilo', next);
    else url.searchParams.delete('estilo');
    window.history.replaceState(window.history.state, '', url);
  };

  const ready = !sync || sync.ready;
  const viewProps = { state, dispatch, writeBlocked: sync ? !sync.ready || sync.pending > 0 : undefined };

  return (
    <div className={styles.shell} data-balance-scheme={scheme} data-balance-style={designStyle}>
      <SideNav view={view} onNavigate={setView} sync={sync} notice={notice} />
      {!ready ? (
        <main className={styles.waiting} aria-busy={sync?.phase === 'syncing' || sync?.phase === 'connecting'}>
          <h1 className={ui.pageTitle}>Diario</h1>
          <p>{sync?.phase === 'error' || sync?.phase === 'offline' ? 'Aún no pudimos cargar tu cuenta.' : 'Cargando tus registros…'}</p>
          {onLogout && <button type="button" className={ui.button} onClick={onLogout}>Cerrar sesión</button>}
        </main>
      ) : (
        <>
          {view === 'diary' && <DiaryView {...viewProps} />}
          {view === 'library' && <LibraryView {...viewProps} />}
          {view === 'summary' && <SummaryView {...viewProps} />}
          {view === 'settings' && <SettingsView {...viewProps} designStyle={designStyle} onDesignStyleChange={changeStyle} onLogout={onLogout} />}
        </>
      )}
    </div>
  );
}
