// Sesja (rola po zalogowaniu) i motyw aplikacji (ciemny domyślnie, jasny opcjonalnie).
//
// Sesja trzymana w sessionStorage: każda karta przeglądarki ma własne logowanie, więc na
// jednym laptopie można mieć obok siebie kartę obywatela i kartę Sztabu.
// Motyw trzymany w localStorage (wspólny dla wszystkich kart).

import { useSyncExternalStore } from 'react';

export type Role = 'citizen' | 'command';

export interface Session {
  role: Role;
  name: string;
}

/** Konto Sztabu w wersji demonstracyjnej (offline, bez serwera uwierzytelniania). */
export const COMMAND_ACCOUNT = { login: 'sztab', password: 'sztab2026' };

const SESSION_KEY = 'aegis.session.v1';
const THEME_KEY = 'aegis.theme.v1';

export type Theme = 'dark' | 'light';

function readSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    return s.role === 'citizen' || s.role === 'command' ? s : null;
  } catch {
    return null;
  }
}

function readTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

let session: Session | null = readSession();
let theme: Theme = readTheme();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function applyTheme() {
  document.documentElement.classList.toggle('light', theme === 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f1f5f9' : '#000000');
}
applyTheme();

export function login(s: Session) {
  session = s;
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
  } catch {
    /* brak storage — sesja tylko w pamięci */
  }
  emit();
}

export function logout() {
  session = null;
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
  emit();
}

export function toggleTheme() {
  theme = theme === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* ignore */
  }
  applyTheme();
  emit();
}

export const useSession = () => useSyncExternalStore(subscribe, () => session);
export const useTheme = () => useSyncExternalStore(subscribe, () => theme);
