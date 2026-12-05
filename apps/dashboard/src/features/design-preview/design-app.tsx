import { useLayoutEffect, useState } from 'react';
import { DiaryView } from './components/diary-view/diary-view.tsx';
import { LibraryView } from './components/library-view/library-view.tsx';
import { SettingsView } from './components/settings-view/settings-view.tsx';
import { SideNav } from './components/side-nav/side-nav.tsx';
import { SummaryView } from './components/summary-view/summary-view.tsx';
import { useDesignStore } from './hooks/use-design-store.ts';
import type { View } from './state/mock-store.ts';
import type { DesignStyle } from './types.ts';
import styles from './design-app.module.css';
import './preview-theme.css';

/** Design preview backed by an in-memory example dataset. */
export function DesignApp() {
  const { state, dispatch, scheme } = useDesignStore();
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

  return (
    <div className={styles.shell} data-balance-scheme={scheme} data-balance-style={designStyle}>
      <SideNav view={view} onNavigate={setView} />
      {view === 'diary' && <DiaryView state={state} dispatch={dispatch} />}
      {view === 'library' && <LibraryView state={state} dispatch={dispatch} />}
      {view === 'summary' && <SummaryView state={state} dispatch={dispatch} />}
      {view === 'settings' && <SettingsView state={state} dispatch={dispatch} designStyle={designStyle} onDesignStyleChange={changeStyle} />}
    </div>
  );
}
