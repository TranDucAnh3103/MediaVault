import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/600.css';
import './styles/tokens.css';
import './styles/app.css';
import App from './App';
import { registerServiceWorker } from './pwa/registerSW';

registerServiceWorker();

// Prevent accidental iOS/PWA pinch-zoom gestures and force every page reload to start at the top
if (typeof window !== 'undefined') {
  if ('scrollRestoration' in window.history) {
    window.history.scrollRestoration = 'manual';
  }
  const forceScrollTop = () => {
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    } catch {
      // Ignore in non-browser test environments
    }
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
  };
  forceScrollTop();
  window.addEventListener('beforeunload', forceScrollTop);
  window.addEventListener('pageshow', forceScrollTop);
  window.addEventListener('load', () => {
    window.requestAnimationFrame(forceScrollTop);
  });

  const isStandalonePwa =
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) ||
    Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);

  if (isStandalonePwa) {
    const preventGesture = (e: Event) => e.preventDefault();
    document.addEventListener('gesturestart', preventGesture, { passive: false });
    document.addEventListener('gesturechange', preventGesture, { passive: false });
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
