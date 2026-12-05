import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import './styles/tokens.css';
import './styles/reset.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Failed to find the root element');
}

const { pathname } = window.location;
const useDesignPreview = import.meta.env.VITE_DASHBOARD_UI === 'design'
  || pathname === '/v2'
  || pathname === '/v2/';

if (useDesignPreview) {
  const fonts = document.createElement('link');
  fonts.rel = 'stylesheet';
  fonts.href =
    'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,700&family=Figtree:wght@400..800&family=Inter:wght@400;500;600&display=swap';
  document.head.append(fonts);
}

// Keep the preview bundle and its styles off the terminal routes.
const DesignApp = useDesignPreview
  ? lazy(() => import('./features/design-preview/design-app.tsx').then((module) => ({ default: module.DesignApp })))
  : null;

createRoot(rootElement).render(
  <StrictMode>
    {DesignApp ? (
      <Suspense fallback={null}>
        <DesignApp />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
