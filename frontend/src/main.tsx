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

// Prevent accidental iOS/PWA pinch-zoom gestures when launched as an installed standalone app
if (typeof window !== 'undefined') {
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
