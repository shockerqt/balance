import { useState } from 'react';
import { DiaryView } from './components/diary-view/diary-view.tsx';
import { LibraryView } from './components/library-view/library-view.tsx';
import { SettingsView } from './components/settings-view/settings-view.tsx';
import { SideNav } from './components/side-nav/side-nav.tsx';
import { SummaryView } from './components/summary-view/summary-view.tsx';
import { useDesignStore } from './hooks/use-design-store.ts';
import type { View } from './state/mock-store.ts';
import styles from './design-app.module.css';

/**
 * BAL-111 design preview: static UI over an in-memory mock store. Rendered only
 * when built with VITE_DASHBOARD_UI=design (see apps/dashboard/docs/design-preview.md).
 */
export function DesignApp() {
  const { state, dispatch, scheme } = useDesignStore();
  const [view, setView] = useState<View>('diary');

  return (
    <div className={styles.shell} data-balance-scheme={scheme}>
      <SideNav view={view} onNavigate={setView} />
      {view === 'diary' && <DiaryView state={state} dispatch={dispatch} />}
      {view === 'library' && <LibraryView state={state} dispatch={dispatch} />}
      {view === 'summary' && <SummaryView state={state} dispatch={dispatch} />}
      {view === 'settings' && <SettingsView state={state} dispatch={dispatch} />}
    </div>
  );
}
