// Generuje lokalny certyfikat deweloperski (self-signed) dla HTTPS w `npm run dev`.
// HTTPS jest potrzebne na telefonie: bez niego przeglądarka blokuje kamerę (skan QR),
// schowek i Service Worker. Używa `openssl` (jest w Git for Windows) — bez nowych zależności.
// Uruchom: npm run cert   → pliki trafiają do ./certs (ignorowane przez git).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';

const candidates = [
  'openssl',
  'C:/Program Files/Git/usr/bin/openssl.exe',
  'C:/Program Files/Git/mingw64/bin/openssl.exe',
];
const openssl = candidates.find((c) => {
  try {
    execFileSync(c, ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
});
if (!openssl) {
  console.error('Nie znaleziono openssl. Zainstaluj Git for Windows albo OpenSSL i spróbuj ponownie.');
  process.exit(1);
}

const ips = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);
const san = ['DNS:localhost', 'IP:127.0.0.1', ...ips.map((ip) => `IP:${ip}`)].join(',');

const dir = 'certs';
if (!existsSync(dir)) mkdirSync(dir);
const cfg = join(dir, 'openssl.cnf');
writeFileSync(
  cfg,
  `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=OmniNode dev\n[ext]\nsubjectAltName=${san}\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`,
);
execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '825', '-keyout', join(dir, 'dev-key.pem'), '-out', join(dir, 'dev-cert.pem'), '-config', cfg], {
  stdio: 'inherit',
});
console.log(`\nCertyfikat gotowy (${san}).`);
console.log('Uruchom `npm run dev` i otwórz na telefonie https://<IP-laptopa>:5173 (zaakceptuj ostrzeżenie o certyfikacie).');
