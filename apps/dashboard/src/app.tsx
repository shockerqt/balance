import { lazy, Suspense, type ReactNode } from 'react';
import { DashboardAuthProvider, useDashboardAuth } from './features/auth/hooks/use-dashboard-auth.tsx';
import { AuthGate } from './features/auth/components/auth-gate/auth-gate.tsx';
import { FoodLog } from './features/food-log/components/food-log/food-log.tsx';
import styles from './app.module.css';

const DesignApp = lazy(() =>
  import('./features/design-preview/design-app.tsx').then(({ DesignApp }) => ({ default: DesignApp })),
);
const ConnectedDesignApp = lazy(() =>
  import('./features/design-preview/design-app.tsx').then(({ ConnectedDesignApp }) => ({ default: ConnectedDesignApp })),
);

function DesignSurface({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <link
        rel="stylesheet"
        href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,700&family=Figtree:wght@400..800&family=Inter:wght@400;500;600&display=swap"
      />
      {children}
    </Suspense>
  );
}

function DashboardRoute() {
  const auth = useDashboardAuth();
  if (auth.isLoading || !auth.user || !auth.accessToken) {
    return <AuthGate loading={auth.isLoading} error={auth.error} onLogin={() => void auth.login()} />;
  }

  // The auth hook restores the destination before adopting the verified session.
  const { pathname } = window.location;
  if (pathname === '/v2' || pathname === '/v2/') {
    return (
      <DesignSurface>
        <ConnectedDesignApp
          key={auth.user.id}
          userId={String(auth.user.id)}
          accessToken={auth.accessToken}
          onLogout={() => void auth.logout()}
        />
      </DesignSurface>
    );
  }

  return (
    <>
      <div className={styles.account}>
        <span>{auth.user.email}</span>
        <button type="button" onClick={() => void auth.logout()}>logout</button>
      </div>
      <FoodLog />
    </>
  );
}

export function App() {
  if (import.meta.env.VITE_DASHBOARD_UI === 'design') {
    return <DesignSurface><DesignApp /></DesignSurface>;
  }

  return (
    <DashboardAuthProvider>
      <DashboardRoute />
    </DashboardAuthProvider>
  );
}

export default App;
