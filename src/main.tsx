import React from 'react';
import ReactDOM from 'react-dom/client';
import { resetAccountsIfStale } from './dataReset';
import './index.css';

// Najpierw ewentualny reset kont (zanim aplikacja otworzy bazę), potem właściwa aplikacja.
void resetAccountsIfStale().then(async () => {
  const { default: App } = await import('./App');
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});

// Offline-first: cache the app shell so it reloads with no internet (production builds only —
// in `npm run dev` a Service Worker would serve stale modules).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('[sw] registration failed', e));
  });
}
