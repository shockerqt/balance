import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import './styles/tokens.css';
import './styles/reset.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Failed to find the root element');
}

// BAL-111: the design preview only renders in builds made with
// VITE_DASHBOARD_UI=design; every other build keeps the terminal app.
const useDesignPreview = import.meta.env.VITE_DASHBOARD_UI === 'design';

if (useDesignPreview) {
  const fonts = document.createElement('link');
  fonts.rel = 'stylesheet';
  fonts.href =
    'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,700&family=Inter:wght@400;500;600&display=swap';
  document.head.append(fonts);
}

// Loaded lazily so the default build tree-shakes the preview (JS and CSS) away.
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
