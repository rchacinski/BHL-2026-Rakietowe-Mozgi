import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Mesh router (npm run server) listens on :8080. The dev server proxies `/mesh` to it, so a
// phone opening the app over HTTPS uses same-origin `wss://<laptop>/mesh` (no mixed content).
const meshProxy = { '/mesh': { target: 'ws://localhost:8080', ws: true } };

// HTTPS (wymagane na telefonie dla kamery/QR i schowka): certyfikat z `npm run cert`.
// Bez certyfikatu albo z `--mode http` serwer działa po zwykłym HTTP.
const KEY = 'certs/dev-key.pem';
const CERT = 'certs/dev-cert.pem';

export default defineConfig(({ mode }) => {
  const https = mode !== 'http' && existsSync(KEY) && existsSync(CERT) ? { key: readFileSync(KEY), cert: readFileSync(CERT) } : undefined;
  return {
    plugins: [react(), tailwindcss()],
    server: { host: true, port: 5173, proxy: meshProxy, https },
    // `npm run build && npm run preview` = production build with the offline Service Worker.
    preview: { host: true, port: 4173, proxy: meshProxy, https },
  };
});
