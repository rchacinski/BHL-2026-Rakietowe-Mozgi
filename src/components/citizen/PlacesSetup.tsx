// Konfiguracja miejsc (dom wymagany, szkoła i praca opcjonalnie) + pobranie mapy offline.
// Wyświetlana przy pierwszym logowaniu obywatela i z poziomu Profilu.

import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Briefcase, Check, Crosshair, Download, GraduationCap, Home, Loader2, MapPin, Search, Trash2, X } from 'lucide-react';
import { CITY_BOUNDS, downloadCityMap, type DownloadProgress, loadMapStyle, mapDownloadedAt } from '../../map/offlineMap';
import { useTheme } from '../shell/session';
import { type AddressHit, currentPosition, hasRequiredPlaces, type Place, PLACE_LABEL, type PlaceKind, savePlaces, searchAddress, usePlaces } from './places';

const KINDS: Array<{ kind: PlaceKind; icon: React.ReactNode; required: boolean }> = [
  { kind: 'home', icon: <Home className="h-5 w-5" />, required: true },
  { kind: 'school', icon: <GraduationCap className="h-5 w-5" />, required: false },
  { kind: 'work', icon: <Briefcase className="h-5 w-5" />, required: false },
];

export function PlacesSetup({ onDone, onCancel, firstRun }: { onDone(): void; onCancel?: () => void; firstRun?: boolean }) {
  const saved = usePlaces();
  const [draft, setDraft] = useState<Place[]>(saved);
  const [editing, setEditing] = useState<PlaceKind | null>(firstRun && !saved.length ? 'home' : null);
  const set = (p: Place) => setDraft((d) => [...d.filter((x) => x.kind !== p.kind), p]);
  const remove = (k: PlaceKind) => setDraft((d) => d.filter((x) => x.kind !== k));
  const ok = hasRequiredPlaces(draft);

  return (
    <div className="flex h-full flex-col bg-slate-950">
      <header className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <h1 className="text-base font-black text-white">{firstRun ? 'Twoje miejsca' : 'Moje miejsca'}</h1>
        {onCancel && (
          <button type="button" onClick={onCancel} aria-label="Zamknij" className="flex h-10 w-10 items-center justify-center text-slate-400">
            <X className="h-5 w-5" />
          </button>
        )}
      </header>
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        <p className="text-sm text-slate-400">
          Gdy sieć komórkowa nie działa, wiadomości do Ciebie są kierowane przez bramy LoRa w okolice miejsc, w których zwykle bywasz.
          Adres domu jest wymagany. Adresy widzą tylko bramy sieci — nie są publikowane.
        </p>

        {KINDS.map(({ kind, icon, required }) => {
          const p = draft.find((x) => x.kind === kind);
          return (
            <div key={kind} className="rounded-2xl border border-slate-800 bg-slate-900 p-3">
              <div className="flex items-center gap-3">
                <span className="text-cyan-400">{icon}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-black text-white">
                    {PLACE_LABEL[kind]} {required ? <span className="text-red-400">*</span> : <span className="text-xs font-semibold text-slate-500">(opcjonalnie)</span>}
                  </div>
                  <div className="truncate text-xs text-slate-400">{p ? p.label : 'Nie ustawiono'}</div>
                </div>
                {p && !required && (
                  <button type="button" aria-label="Usuń" onClick={() => remove(kind)} className="flex h-10 w-10 items-center justify-center text-slate-500">
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setEditing(editing === kind ? null : kind)}
                  className="min-h-10 rounded-xl border border-slate-700 px-3 text-xs font-bold text-cyan-300"
                >
                  {editing === kind ? 'Zwiń' : p ? 'Zmień' : 'Ustaw'}
                </button>
              </div>
              {editing === kind && (
                <PlaceEditor
                  kind={kind}
                  onPick={(pl) => {
                    set(pl);
                    setEditing(null);
                  }}
                />
              )}
            </div>
          );
        })}

        <MapDownloadCard />
      </div>
      <footer className="border-t border-slate-800 p-4">
        <button
          type="button"
          disabled={!ok}
          onClick={() => {
            savePlaces(draft);
            onDone();
          }}
          className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-cyan-500 text-base font-black text-slate-950 disabled:opacity-40"
        >
          <Check className="h-5 w-5" /> {firstRun ? 'Zapisz i przejdź dalej' : 'Zapisz'}
        </button>
        {!ok && <p className="mt-2 text-center text-xs text-slate-500">Ustaw adres domu, aby kontynuować.</p>}
      </footer>
    </div>
  );
}

function PlaceEditor({ kind, onPick }: { kind: PlaceKind; onPick(p: Place): void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<AddressHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  const search = async () => {
    if (q.trim().length < 3) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await searchAddress(q.trim());
      setHits(r);
      if (!r.length) setErr('Nie znaleziono adresu w Warszawie. Spróbuj inaczej albo wskaż na mapie.');
    } catch {
      setErr('Wyszukiwanie wymaga internetu. Wskaż miejsce na mapie albo użyj GPS.');
    } finally {
      setBusy(false);
    }
  };

  const gps = async () => {
    setBusy(true);
    setErr(null);
    try {
      const p = await currentPosition();
      onPick({ kind, label: `Moja lokalizacja (${p.lat.toFixed(4)}, ${p.lon.toFixed(4)})`, ...p });
    } catch (e) {
      setErr(`${(e as Error).message}. Wpisz adres albo wskaż na mapie.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 space-y-2">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Ulica i numer, np. Marszałkowska 10"
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 text-sm text-white placeholder:text-slate-500"
        />
        <button type="submit" aria-label="Szukaj" className="flex min-h-11 min-w-11 items-center justify-center rounded-xl bg-slate-800 text-cyan-300">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
        </button>
      </form>
      {hits?.map((h) => (
        <button
          key={`${h.lat},${h.lon}`}
          type="button"
          onClick={() => onPick({ kind, ...h })}
          className="flex w-full items-center gap-2 rounded-xl border border-slate-800 px-3 py-2 text-left text-sm text-slate-200 hover:border-slate-600"
        >
          <MapPin className="h-4 w-4 shrink-0 text-cyan-400" /> {h.label}
        </button>
      ))}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => setPicking(true)} className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-700 text-xs font-bold text-slate-200">
          <MapPin className="h-4 w-4" /> Wskaż na mapie
        </button>
        <button type="button" onClick={gps} className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-700 text-xs font-bold text-slate-200">
          <Crosshair className="h-4 w-4" /> Jestem tutaj (GPS)
        </button>
      </div>
      {err && <p className="text-xs text-amber-300">{err}</p>}
      {picking && (
        <MapPicker
          title={`${PLACE_LABEL[kind]} — przesuń mapę`}
          onCancel={() => setPicking(false)}
          onPick={(p) => {
            setPicking(false);
            onPick({ kind, label: `Wskazane na mapie (${p.lat.toFixed(4)}, ${p.lon.toFixed(4)})`, ...p });
          }}
        />
      )}
    </div>
  );
}

/** Pełnoekranowy wybór punktu: przesuń mapę pod celownik i zatwierdź. Działa offline (mapa z pamięci). */
function MapPicker({ title, onPick, onCancel }: { title: string; onPick(p: { lat: number; lon: number }): void; onCancel(): void }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const theme = useTheme();
  useEffect(() => {
    if (!el.current) return;
    const m = new maplibregl.Map({
      container: el.current,
      style: { version: 8, sources: {}, layers: [] },
      center: [(CITY_BOUNDS.west + CITY_BOUNDS.east) / 2, (CITY_BOUNDS.north + CITY_BOUNDS.south) / 2],
      zoom: 11.5,
      attributionControl: false,
    });
    map.current = m;
    void loadMapStyle(theme).then((s) => m.setStyle(s)).catch(() => undefined);
    return () => m.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <span className="text-sm font-black text-white">{title}</span>
        <button type="button" onClick={onCancel} aria-label="Anuluj" className="flex h-10 w-10 items-center justify-center text-slate-400">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="relative flex-1">
        <div ref={el} style={{ position: 'absolute', inset: 0 }} />
        <MapPin className="pointer-events-none absolute left-1/2 top-1/2 h-9 w-9 -translate-x-1/2 -translate-y-full text-red-500 drop-shadow" fill="currentColor" stroke="#fff" />
      </div>
      <div className="p-4">
        <button
          type="button"
          onClick={() => {
            const c = map.current?.getCenter();
            if (c) onPick({ lat: c.lat, lon: c.lng });
          }}
          className="min-h-[52px] w-full rounded-2xl bg-cyan-500 text-base font-black text-slate-950"
        >
          Ustaw tutaj
        </button>
      </div>
    </div>
  );
}

/** Pobranie mapy Warszawy do pamięci telefonu — jak „mapy offline” w Google Maps. */
export function MapDownloadCard() {
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>(() => (mapDownloadedAt() ? 'done' : 'idle'));
  const [err, setErr] = useState<string | null>(null);
  const at = mapDownloadedAt();

  const start = async () => {
    setState('busy');
    setErr(null);
    try {
      const p = await downloadCityMap(setProgress);
      setState(p.failed ? 'error' : 'done');
      if (p.failed) setErr(`Nie pobrano ${p.failed} fragmentów — spróbuj ponownie.`);
    } catch (e) {
      setState('error');
      setErr((e as Error).message);
    }
  };

  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900 p-3">
      <div className="flex items-center gap-3">
        <Download className="h-5 w-5 text-cyan-400" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-black text-white">Mapa Warszawy offline</div>
          <div className="text-xs text-slate-400">
            {state === 'busy'
              ? `Pobieranie… ${pct}% (${((progress?.bytes ?? 0) / 1e6).toFixed(1)} MB)`
              : state === 'done' && at
                ? `Pobrana ${new Date(at).toLocaleDateString('pl-PL')} — działa bez internetu`
                : 'Pobierz, zanim zabraknie internetu (ok. 30–60 MB)'}
          </div>
        </div>
        <button
          type="button"
          disabled={state === 'busy'}
          onClick={start}
          className="min-h-10 rounded-xl bg-slate-800 px-3 text-xs font-bold text-cyan-300 disabled:opacity-50"
        >
          {state === 'busy' ? <Loader2 className="h-4 w-4 animate-spin" /> : state === 'done' ? 'Odśwież' : 'Pobierz'}
        </button>
      </div>
      {state === 'busy' && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800">
          <div className="h-full bg-cyan-500" style={{ width: `${pct}%` }} />
        </div>
      )}
      {err && <p className="mt-2 text-xs text-amber-300">{err}</p>}
    </div>
  );
}
