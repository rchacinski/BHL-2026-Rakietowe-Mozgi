// Miejsca użytkownika (dom / szkoła / praca) — wymagane: wg nich bramy LoRa szukają adresata
// wiadomości (patrz src/network/routing.ts). Zapisane lokalnie na urządzeniu.

import { useSyncExternalStore } from 'react';
import type { Place, PlaceKind } from '../../network/routing';

export type { Place, PlaceKind };
export { PLACE_LABEL } from '../../network/routing';

const KEY = 'aegis-places';
const listeners = new Set<() => void>();
let cache: Place[] | null = null;

export function loadPlaces(): Place[] {
  if (cache) return cache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Place[];
    cache = Array.isArray(raw) ? raw.filter((p) => p && typeof p.lat === 'number' && typeof p.lon === 'number') : [];
  } catch {
    cache = [];
  }
  return cache;
}

export function savePlaces(places: Place[]) {
  cache = places;
  localStorage.setItem(KEY, JSON.stringify(places));
  listeners.forEach((l) => l());
}

export function usePlaces(): Place[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    loadPlaces,
  );
}

/** Wymagane minimum: adres domu. */
export const hasRequiredPlaces = (places: Place[]) => places.some((p) => p.kind === 'home');

export interface AddressHit {
  label: string;
  lat: number;
  lon: number;
}

/**
 * Wyszukiwanie adresu w Warszawie (OpenStreetMap Nominatim) — działa tylko z internetem, czyli
 * przy konfiguracji aplikacji. Offline można wskazać miejsce na mapie albo użyć GPS.
 */
export async function searchAddress(q: string, signal?: AbortSignal): Promise<AddressHit[]> {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('q', q);
  url.searchParams.set('countrycodes', 'pl');
  url.searchParams.set('viewbox', '20.84,52.375,21.28,52.085');
  url.searchParams.set('bounded', '1');
  url.searchParams.set('limit', '6');
  url.searchParams.set('accept-language', 'pl');
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = (await res.json()) as Array<{ display_name: string; lat: string; lon: string }>;
  return rows.map((r) => ({ label: shortAddress(r.display_name), lat: Number(r.lat), lon: Number(r.lon) }));
}

/** „Marszałkowska 10, Śródmieście Południowe, …, Polska” → pierwsze 3 człony. */
function shortAddress(s: string) {
  return s
    .split(', ')
    .filter((x) => !/^(Polska|Warszawa|województwo .*|\d{2}-\d{3})$/.test(x))
    .slice(0, 3)
    .join(', ');
}

/** Bieżąca pozycja z GPS (wymaga https). */
export function currentPosition(): Promise<{ lat: number; lon: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Brak GPS w tej przeglądarce'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
      (e) => reject(new Error(e.code === e.PERMISSION_DENIED ? 'Brak zgody na lokalizację' : 'Nie udało się ustalić pozycji')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  });
}
