// Prawdziwa mapa (OpenStreetMap, kafelki wektorowe OpenFreeMap) działająca offline.
//
// Jak w Google Maps „mapy offline”: zanim zniknie internet, użytkownik pobiera obszar Warszawy
// (kafelki z0–z14, czcionki, ikony, style). Wszystko trafia do Cache Storage przeglądarki,
// a MapLibre czyta zasoby przez własny protokół `omninode://` → najpierw pamięć podręczna, potem sieć.
// OpenFreeMap: darmowe, bez klucza API, wolno je pobierać i przechowywać offline.

import maplibregl, { type StyleSpecification } from 'maplibre-gl';

const ORIGIN = 'https://tiles.openfreemap.org';
const PROTO = 'omninode';
const CACHE = 'aegis-map-v1';
const DOWNLOADED_KEY = 'aegis-map-downloaded';

/** Obszar do pobrania: cała Warszawa z zapasem. */
export const CITY_BOUNDS = { north: 52.375, south: 52.085, west: 20.84, east: 21.28 };
export const MAX_TILE_ZOOM = 14;

export type MapTheme = 'light' | 'dark';
const STYLE_NAME: Record<MapTheme, string> = { light: 'liberty', dark: 'dark' };

/** Klucz w pamięci: wersja kafelków (`/planet/20250101_…/`) pomijana, żeby aktualizacja nie unieważniała mapy offline. */
function cacheKey(url: string) {
  return url.replace(/\/planet\/[^/]+\/(\d+\/\d+\/\d+\.pbf)$/, '/planet/$1');
}

const toHttps = (url: string) => url.replace(`${PROTO}://`, 'https://');
const toProto = (url: string) => url.replace(/^https:\/\/tiles\.openfreemap\.org/, `${PROTO}://tiles.openfreemap.org`);

function openCache(): Promise<Cache> | null {
  try {
    return typeof caches !== 'undefined' ? caches.open(CACHE) : null; // Cache Storage tylko w bezpiecznym kontekście
  } catch {
    return null;
  }
}

/** Pobierz zasób: kafelki i czcionki najpierw z pamięci; style/TileJSON najpierw z sieci (z limitem czasu). */
async function load(url: string, opts: { networkFirst?: boolean; signal?: AbortSignal } = {}): Promise<ArrayBuffer> {
  const key = cacheKey(url);
  const cache = await openCache();
  const fromCache = async () => (cache ? ((await cache.match(key))?.arrayBuffer() ?? null) : null);
  const fromNetwork = async () => {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), opts.networkFirst ? 4000 : 15000);
    opts.signal?.addEventListener('abort', () => ctrl.abort());
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (cache) await cache.put(key, new Response(buf.slice(0), { headers: { 'content-type': res.headers.get('content-type') ?? '' } }));
      return buf;
    } finally {
      window.clearTimeout(timer);
    }
  };
  if (!opts.networkFirst) {
    const hit = await fromCache();
    if (hit) return hit;
    return fromNetwork();
  }
  try {
    return await fromNetwork();
  } catch (e) {
    const hit = await fromCache();
    if (hit) return hit;
    throw e;
  }
}

/** Podmienia adresy OpenFreeMap na `omninode://`, żeby każde żądanie szło przez pamięć offline. */
function rewrite<T>(value: T): T {
  if (typeof value === 'string') return toProto(value) as T;
  if (Array.isArray(value)) return value.map(rewrite) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = rewrite(v);
    return out as T;
  }
  return value;
}

let registered = false;
function ensureProtocol() {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol(PROTO, async (params, abort) => {
    const url = toHttps(params.url);
    const isJson = params.type === 'json';
    const buf = await load(url, { networkFirst: isJson && !url.includes('/fonts/'), signal: abort.signal });
    if (isJson) return { data: rewrite(JSON.parse(new TextDecoder().decode(buf))) };
    if (params.type === 'string') return { data: new TextDecoder().decode(buf) };
    return { data: buf };
  });
}

/** Styl mapy (jasny = „liberty”, ciemny = „dark”) z adresami przez pamięć offline. */
export async function loadMapStyle(theme: MapTheme): Promise<StyleSpecification> {
  ensureProtocol();
  const buf = await load(`${ORIGIN}/styles/${STYLE_NAME[theme]}`, { networkFirst: true });
  const style = JSON.parse(new TextDecoder().decode(buf)) as StyleSpecification;
  // Cieniowanie terenu Natural Earth (z0–6) jest zbędne dla mapy miasta — mniej do pobrania.
  delete (style.sources as Record<string, unknown>).ne2_shaded;
  style.layers = style.layers.filter((l) => !('source' in l) || l.source !== 'ne2_shaded');
  // Polskie nazwy (pole `name` w danych OSM to nazwa lokalna: „Warszawa”, nie „Warsaw”).
  for (const l of style.layers) {
    const layout = (l as { layout?: Record<string, unknown> }).layout;
    if (layout?.['text-field'] && JSON.stringify(layout['text-field']).includes('name')) {
      layout['text-field'] = ['coalesce', ['get', 'name:pl'], ['get', 'name']];
    }
  }
  if (theme === 'dark') navyDark(style);
  return rewrite(style);
}

/**
 * Ciemny motyw: oryginalny styl „dark” jest prawie czarny i mało kontrastowy. Przemalowujemy go
 * na granatowo i rozjaśniamy to, co ważne w kryzysie: ulice, wodę i nazwy. Kolory podmieniamy po
 * pobraniu stylu, więc działa to też na mapie zapisanej offline.
 */
const NAVY = {
  bg: '#0b1729',
  land: '#0e1d33',
  green: '#11283a',
  water: '#1f4673',
  building: '#16294a',
  buildingLine: '#20375c',
  path: '#1d3355',
  minor: '#26406a',
  major: '#35588c',
  majorCase: 'rgba(110,145,200,0.55)',
  motorway: '#4a6fa8',
  motorwayCase: 'rgba(140,170,220,0.6)',
  rail: '#2c4266',
  border: '#3a5480',
  label: '#b4c6e2',
  labelDim: '#8ea3c4',
  waterLabel: '#8fb6e6',
  halo: 'rgba(8,18,34,0.9)',
};

const DARK_PAINT: Record<string, Record<string, unknown>> = {
  background: { 'background-color': NAVY.bg },
  water: { 'fill-color': NAVY.water },
  waterway: { 'line-color': NAVY.water },
  landcover_ice_shelf: { 'fill-color': NAVY.land },
  landcover_glacier: { 'fill-color': NAVY.land },
  landuse_residential: { 'fill-color': NAVY.land },
  landcover_wood: { 'fill-color': NAVY.green },
  landuse_park: { 'fill-color': NAVY.green },
  water_name: { 'text-color': NAVY.waterLabel, 'text-halo-color': NAVY.halo },
  building: { 'fill-color': NAVY.building, 'fill-outline-color': NAVY.buildingLine },
  'aeroway-taxiway': { 'line-color': NAVY.minor },
  'aeroway-runway-casing': { 'line-color': NAVY.majorCase },
  'aeroway-area': { 'fill-color': NAVY.land },
  'aeroway-runway': { 'line-color': NAVY.major },
  road_area_pier: { 'fill-color': NAVY.bg },
  road_pier: { 'line-color': NAVY.bg },
  highway_path: { 'line-color': NAVY.path },
  highway_minor: { 'line-color': NAVY.minor },
  highway_major_casing: { 'line-color': NAVY.majorCase },
  highway_major_inner: { 'line-color': NAVY.major },
  highway_major_subtle: { 'line-color': NAVY.major },
  highway_motorway_casing: { 'line-color': NAVY.motorwayCase },
  highway_motorway_inner: { 'line-color': NAVY.motorway },
  highway_motorway_subtle: { 'line-color': NAVY.motorway },
  railway_transit: { 'line-color': NAVY.rail },
  railway_transit_dashline: { 'line-color': NAVY.bg },
  railway_minor: { 'line-color': NAVY.rail },
  railway_minor_dashline: { 'line-color': NAVY.bg },
  railway: { 'line-color': NAVY.rail },
  railway_dashline: { 'line-color': NAVY.bg },
  highway_name_other: { 'text-color': NAVY.labelDim, 'text-halo-color': NAVY.halo },
  highway_name_motorway: { 'text-color': NAVY.labelDim, 'text-halo-color': NAVY.halo },
  boundary_state: { 'line-color': NAVY.border },
  'boundary_country_z0-4': { 'line-color': NAVY.border },
  'boundary_country_z5-': { 'line-color': NAVY.border },
};

function navyDark(style: StyleSpecification) {
  for (const l of style.layers) {
    const paint = ((l as { paint?: Record<string, unknown> }).paint ??= {});
    const over = DARK_PAINT[l.id];
    if (over) Object.assign(paint, over);
    else if (l.id.startsWith('place_')) Object.assign(paint, { 'text-color': NAVY.label, 'text-halo-color': NAVY.halo, 'text-halo-width': 1.4 });
  }
}

/* -------------------------------------------------------------- pobieranie miasta */

function lon2tile(lon: number, z: number) {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}
function lat2tile(lat: number, z: number) {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}

export function cityTileList(template: string): string[] {
  const urls: string[] = [];
  for (let z = 0; z <= MAX_TILE_ZOOM; z++) {
    const x0 = lon2tile(CITY_BOUNDS.west, z);
    const x1 = lon2tile(CITY_BOUNDS.east, z);
    const y0 = lat2tile(CITY_BOUNDS.north, z);
    const y1 = lat2tile(CITY_BOUNDS.south, z);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) urls.push(template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)));
  }
  return urls;
}

export interface DownloadProgress {
  done: number;
  total: number;
  bytes: number;
  failed: number;
}

/** Zakresy znaków czcionek: łacina, polskie litery (256–511), cudzysłowy i myślniki (8192–8447). */
const GLYPH_RANGES = ['0-255', '256-511', '8192-8447'];

/** Pobiera całą mapę Warszawy do pamięci urządzenia (oba motywy). */
export async function downloadCityMap(onProgress: (p: DownloadProgress) => void, signal?: AbortSignal): Promise<DownloadProgress> {
  ensureProtocol();
  if (!(await openCache())) throw new Error('Pamięć offline wymaga połączenia przez https://');
  const urls = new Set<string>();
  for (const theme of ['light', 'dark'] as MapTheme[]) {
    const raw = JSON.parse(new TextDecoder().decode(await load(`${ORIGIN}/styles/${STYLE_NAME[theme]}`, { networkFirst: true }))) as StyleSpecification & {
      sprite?: string;
      glyphs?: string;
    };
    if (typeof raw.sprite === 'string') for (const s of ['', '@2x']) for (const ext of ['json', 'png']) urls.add(`${raw.sprite}${s}.${ext}`);
    const fonts = new Set<string>();
    for (const l of raw.layers) {
      const f = (l as { layout?: { 'text-font'?: unknown } }).layout?.['text-font'];
      if (Array.isArray(f)) fonts.add(f.join(','));
    }
    if (raw.glyphs) for (const f of fonts) for (const r of GLYPH_RANGES) urls.add(raw.glyphs.replace('{fontstack}', encodeURIComponent(f)).replace('{range}', r));
    for (const src of Object.values(raw.sources)) {
      const u = (src as { url?: string }).url;
      if (!u) continue;
      const tj = JSON.parse(new TextDecoder().decode(await load(u, { networkFirst: true }))) as { tiles?: string[] };
      for (const t of tj.tiles ?? []) cityTileList(t).forEach((x) => urls.add(x));
    }
  }

  const list = [...urls];
  const p: DownloadProgress = { done: 0, total: list.length, bytes: 0, failed: 0 };
  onProgress({ ...p });
  let next = 0;
  const worker = async () => {
    while (next < list.length && !signal?.aborted) {
      const url = list[next++];
      try {
        p.bytes += (await load(url, { signal })).byteLength;
      } catch {
        p.failed++;
      }
      p.done++;
      if (p.done % 10 === 0 || p.done === p.total) onProgress({ ...p });
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (!signal?.aborted && p.failed === 0) localStorage.setItem(DOWNLOADED_KEY, String(Date.now()));
  return p;
}

export function mapDownloadedAt(): number | null {
  const v = Number(localStorage.getItem(DOWNLOADED_KEY));
  return Number.isFinite(v) && v > 0 ? v : null;
}

export const MAP_ATTRIBUTION = '© OpenStreetMap · OpenFreeMap';
