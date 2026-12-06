// Jednorazowe czyszczenie danych kont na urządzeniu.
// Konta (tożsamość, kontakty, wiadomości, zgłoszenia, miejsca) żyją tylko w pamięci przeglądarki
// każdego telefonu — serwer niczego nie zapisuje na dysku. Podbicie DATA_EPOCH sprawia, że każde
// urządzenie przy następnym otwarciu aplikacji kasuje swoje konto i zaczyna od ekranu powitalnego.
// Motyw i pobrana mapa offline zostają.

const DATA_EPOCH = '2026-12-06-reset-4';
const EPOCH_KEY = 'aegis-data-epoch';

const LOCAL_KEYS = [
  'aegis_mesh_identity_v1', // klucze i identyfikator AEG-…
  'aegis-places', // dom / praca / szkoła
  'aegis-friend-requests',
  'aegis-chat-read',
  'aegis.command.v1', // stan sztabu
];
const SESSION_KEYS = ['aegis.session.v1'];
const IDB_NAME = 'aegis-mesh-offline-v1'; // wiadomości, kontakty, zgłoszenia

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve();
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = req.onerror = () => resolve();
    // Inna karta trzyma bazę otwartą — nie czekamy w nieskończoność.
    req.onblocked = () => setTimeout(resolve, 1500);
  });
}

/** Kasuje dane kont, jeśli urządzenie nie przeszło jeszcze bieżącego resetu. */
export async function resetAccountsIfStale(): Promise<void> {
  try {
    if (localStorage.getItem(EPOCH_KEY) === DATA_EPOCH) return;
    for (const k of LOCAL_KEYS) localStorage.removeItem(k);
    for (const k of SESSION_KEYS) sessionStorage.removeItem(k);
    await deleteDatabase(IDB_NAME);
    localStorage.setItem(EPOCH_KEY, DATA_EPOCH);
  } catch (e) {
    console.warn('[reset] nie udało się wyczyścić danych', e);
  }
}
