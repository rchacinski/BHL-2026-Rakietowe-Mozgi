// Pre-seeded Warsaw topology — the SINGLE source for both the in-browser simulator and the
// Node mesh router (server/warsawTopology.ts imports this file).
//
//  - bramy LoRa (infrastruktura) w REGULARNEJ siatce sześciokątnej co 3,5 km: każda brama widzi
//    tylko 6 najbliższych (zasięg szkieletu 4,5 km), a każdy punkt miasta ma bramę w zasięgu telefonu,
//  - telefony (ludzie) rozrzucone LOSOWO — ale deterministycznie (stałe ziarno), żeby symulator
//    w przeglądarce i router miały ten sam graf — z minimalnymi odstępami, poza Wisłą i poza
//    ikonami/podpisami bram i Sztabu (nic się nie nakłada na mapie),
//  - Sztab Kryzysowy w stałym budynku na Żoliborzu.
// Kilka telefonów ma stałe ID (kontakty demo, „mój telefon”) i stałe miejsca.

import type { MeshNode } from '../../shared/contracts';
import { DISTRICT_LABELS, haversineMeters, VISTULA, WARSAW_BOUNDS } from './geo';

const n = (id: string, label: string, type: MeshNode['type'], lat: number, lon: number): MeshNode => ({
  id,
  label,
  type,
  lat: round6(lat),
  lon: round6(lon),
  online: true,
  airtimeUsedMs: 0,
});

function round6(v: number) {
  return Math.round(v * 1e6) / 1e6;
}

// ≤ 6 ASCII chars: fits the 6-byte Sender_ID field of OMNI-BIN-v1 without loss.
export const COMMAND_CENTER_ID = 'CC-WAW';

/** Link-budget rules shared with the server (meters). */
export const LINK_RULES = {
  phoneToPhoneBle: 1_500,
  phoneToGateway: 3_000,
  loraBackbone: 4_500,
};

// ---------------------------------------------------------------- local km grid

const KM_PER_DEG_LAT = 110.574;
const KM_PER_DEG_LON = 111.32 * Math.cos((((WARSAW_BOUNDS.north + WARSAW_BOUNDS.south) / 2) * Math.PI) / 180);
const WIDTH_KM = (WARSAW_BOUNDS.east - WARSAW_BOUNDS.west) * KM_PER_DEG_LON;
const HEIGHT_KM = (WARSAW_BOUNDS.north - WARSAW_BOUNDS.south) * KM_PER_DEG_LAT;

const toLatLon = (x: number, y: number) => ({ lat: WARSAW_BOUNDS.north - y / KM_PER_DEG_LAT, lon: WARSAW_BOUNDS.west + x / KM_PER_DEG_LON });

/** Odstęp bram LoRa (km) — siatka sześciokątna; < zasięg szkieletu, drugi pierścień (6,1 km) poza nim. */
const GATEWAY_SPACING_KM = 3.5;
/** Ile telefonów losujemy (razem ze stałymi). */
const PHONE_COUNT = 150;
/** Minimalny odstęp między telefonami (km) — ikony się nie nakładają. */
const PHONE_MIN_GAP_KM = 0.75;
/** Telefony nie stoją w Wiśle. */
const RIVER_CLEARANCE_KM = 0.35;
/** Brama nie stoi w korycie rzeki (przesuwamy ją na brzeg). */
const GATEWAY_RIVER_CLEARANCE_KM = 0.45;
/** Brama bliżej Sztabu niż tyle km jest zbędna — Sztab sam jest węzłem LoRa. */
const GATEWAY_CC_GAP_KM = 1.6;
const CC_POS = { lat: 52.269, lon: 20.985 };

const DISTRICT_CODE: Record<string, string> = {
  ŚRÓDMIEŚCIE: 'SRD',
  'PRAGA-PŁN': 'PRA',
  'PRAGA-PŁD': 'PPD',
  MOKOTÓW: 'MOK',
  WOLA: 'WOL',
  URSYNÓW: 'URS',
  ŻOLIBORZ: 'ZOL',
  OCHOTA: 'OCH',
  BIELANY: 'BIE',
  TARGÓWEK: 'TAR',
  WILANÓW: 'WIL',
  WŁOCHY: 'WLO',
};

const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/-(.)/g, (_, c: string) => '-' + c.toUpperCase());

function nearestDistrict(lat: number, lon: number) {
  let best = DISTRICT_LABELS[0];
  let bestD = Infinity;
  for (const d of DISTRICT_LABELS) {
    const m = haversineMeters(lat, lon, d.lat, d.lon);
    if (m < bestD) [best, bestD] = [d, m];
  }
  return best;
}

const toXY = (lat: number, lon: number) => ({ x: (lon - WARSAW_BOUNDS.west) * KM_PER_DEG_LON, y: (WARSAW_BOUNDS.north - lat) * KM_PER_DEG_LAT });

/** Najbliższy punkt osi Wisły (km). */
function riverNearest(x: number, y: number) {
  const pts = VISTULA.map(([lat, lon]) => toXY(lat, lon));
  let best = { d: Infinity, x: 0, y: 0 };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)));
    const px = a.x + t * dx;
    const py = a.y + t * dy;
    const d = Math.hypot(x - px, y - py);
    if (d < best.d) best = { d, x: px, y: py };
  }
  return best;
}

/** Odległość punktu od łamanej Wisły (km, w lokalnym układzie płaskim). */
function riverDistanceKm(x: number, y: number) {
  const pts = VISTULA.map(([lat, lon]) => ({ x: (lon - WARSAW_BOUNDS.west) * KM_PER_DEG_LON, y: (WARSAW_BOUNDS.north - lat) * KM_PER_DEG_LAT }));
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy)));
  }
  return best;
}

// ---------------------------------------------------------------- gateways (hex lattice)

function buildGateways(): MeshNode[] {
  const rowStep = (GATEWAY_SPACING_KM * Math.sqrt(3)) / 2;
  // Rząd środkowy przechodzi przez centrum (PKiN), reszta siatki od niego.
  const anchor = { x: (21.0062 - WARSAW_BOUNDS.west) * KM_PER_DEG_LON, y: (WARSAW_BOUNDS.north - 52.2318) * KM_PER_DEG_LAT };
  const pts: Array<{ x: number; y: number }> = [];
  for (let r = -8; r <= 8; r++) {
    const y = anchor.y + r * rowStep;
    if (y < 0.8 || y > HEIGHT_KM - 0.8) continue;
    const shift = (Math.abs(r) % 2) * (GATEWAY_SPACING_KM / 2);
    for (let c = -8; c <= 8; c++) {
      const x = anchor.x + shift + c * GATEWAY_SPACING_KM;
      if (x < 0.8 || x > WIDTH_KM - 0.8) continue;
      const cc = toXY(CC_POS.lat, CC_POS.lon);
      if (Math.hypot(x - cc.x, y - cc.y) < GATEWAY_CC_GAP_KM) continue;
      // W rzece → przesuń prostopadle na bliższy brzeg.
      const r = riverNearest(x, y);
      if (r.d < GATEWAY_RIVER_CLEARANCE_KM) {
        const len = r.d || 1e-6;
        const ux = r.d ? (x - r.x) / len : 1;
        const uy = r.d ? (y - r.y) / len : 0;
        pts.push({ x: r.x + ux * GATEWAY_RIVER_CLEARANCE_KM, y: r.y + uy * GATEWAY_RIVER_CLEARANCE_KM });
      } else pts.push({ x, y });
    }
  }

  // Nazwy: dzielnica najbliższa bramie; gdy kilka bram ma tę samą dzielnicę, najbliższa centrum
  // dzielnicy dostaje krótkie ID (np. GW-MOK), kolejne numer (GW-MO2).
  const geo = pts.map((p) => toLatLon(p.x, p.y));
  const near = geo.map((g) => {
    const d = nearestDistrict(g.lat, g.lon);
    return { d, m: haversineMeters(g.lat, g.lon, d.lat, d.lon) };
  });
  const ids: string[] = [];
  const names: string[] = [];
  const order = near.map((_, i) => i).sort((a, b) => near[a].m - near[b].m);
  const counters: Record<string, number> = {};
  for (const i of order) {
    const code = DISTRICT_CODE[near[i].d.name];
    const k = (counters[code] = (counters[code] ?? 0) + 1);
    ids[i] = k === 1 ? `GW-${code}` : `GW-${code.slice(0, 2)}${k}`; // ≤ 6 znaków
    names[i] = k === 1 ? titleCase(near[i].d.name) : `${titleCase(near[i].d.name)} ${k}`;
  }
  return geo.map((g, i) => n(ids[i], `LoRa ${names[i]}`, 'LORA_GATEWAY', g.lat, g.lon));
}

// ---------------------------------------------------------------- phones (random, no overlaps)

/** Telefony o stałych ID (używane w demo i testach) — stoją dokładnie tutaj (o ile nic nie zasłaniają). */
const FIXED_PHONES: Array<{ id: string; label: string; lat: number; lon: number }> = [
  { id: 'AEG-C0DE-5A11', label: 'Telefon · Wierzbno', lat: 52.186, lon: 21.027 },
  { id: 'AEG-4E8F-0B93', label: 'Telefon · Dolny Mokotów', lat: 52.198, lon: 21.021 },
  { id: 'AEG-21B4-9E07', label: 'Telefon · Służew', lat: 52.174, lon: 21.033 },
  { id: 'AEG-9D2C-77A0', label: 'Telefon · Pl. Unii', lat: 52.21, lon: 21.016 },
  { id: 'AEG-7F9A-3C12', label: 'Telefon · Ursynów', lat: 52.15, lon: 21.035 },
  { id: 'AEG-B8E2-6A35', label: 'Telefon · Politechnika', lat: 52.2205, lon: 21.0105 },
  { id: 'AEG-5B61-E2F4', label: 'Telefon · Czerniakowska', lat: 52.219, lon: 21.038 },
  { id: 'AEG-A3F0-1C8D', label: 'Telefon · Stadion Narodowy', lat: 52.2395, lon: 21.0458 },
  { id: 'AEG-6E14-D9B2', label: 'Telefon · Praga (Ząbkowska)', lat: 52.2525, lon: 21.042 },
  { id: 'AEG-0F7D-48C6', label: 'Telefon · Wola (Młynów)', lat: 52.2395, lon: 20.9465 },
  { id: 'AEG-E5A9-3F70', label: 'Telefon · Żoliborz (Pl. Wilsona)', lat: 52.2695, lon: 20.9845 },
];

/** Deterministyczny generator liczb losowych (mulberry32) — ten sam graf w przeglądarce i na serwerze. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Czy telefon w (x, y) km nie wchodzi na nic, co już jest na mapie: inne telefony, ikonę bramy
 * i jej podpis (pod bramą), ikonę Sztabu i napis „SZTAB” (nad nim), koryto Wisły.
 */
function phoneFits(x: number, y: number, phones: Array<{ x: number; y: number }>, infra: Array<{ x: number; y: number; cc: boolean }>) {
  if (x < 0.4 || y < 0.4 || x > WIDTH_KM - 0.4 || y > HEIGHT_KM - 0.4) return false;
  if (riverDistanceKm(x, y) < RIVER_CLEARANCE_KM) return false;
  for (const p of phones) if (Math.hypot(x - p.x, y - p.y) < PHONE_MIN_GAP_KM) return false;
  for (const g of infra) {
    const dx = x - g.x;
    const dy = y - g.y; // y rośnie na południe
    if (Math.hypot(dx, dy) < 0.7) return false;
    if (!g.cc && Math.abs(dx) < 0.95 && dy > 0 && dy < 0.8) return false; // podpis bramy
    if (g.cc && Math.abs(dx) < 0.7 && dy < 0 && dy > -0.85) return false; // napis „SZTAB”
  }
  return true;
}

function buildPhones(gateways: MeshNode[]): MeshNode[] {
  const infra = [...gateways.map((g) => ({ ...toXY(g.lat, g.lon), cc: false })), { ...toXY(CC_POS.lat, CC_POS.lon), cc: true }];
  const placed: Array<{ x: number; y: number; id?: string; label?: string }> = [];
  const rand = rng(0x5eed2026);

  // Stałe telefony: dokładnie w swoim miejscu, a gdy coś zasłaniają — najbliższe wolne miejsce obok.
  for (const f of FIXED_PHONES) {
    const o = toXY(f.lat, f.lon);
    let spot = phoneFits(o.x, o.y, placed, infra) ? o : null;
    for (let r = 0.15; !spot && r <= 1.2; r += 0.15) {
      for (let a = 0; a < 12 && !spot; a++) {
        const x = o.x + r * Math.cos((a * Math.PI) / 6);
        const y = o.y + r * Math.sin((a * Math.PI) / 6);
        if (phoneFits(x, y, placed, infra)) spot = { x, y };
      }
    }
    placed.push({ ...(spot ?? o), id: f.id, label: f.label });
  }

  // Reszta: losowe punkty (rzucanie lotkami), aż będzie PHONE_COUNT.
  for (let tries = 0; placed.length < PHONE_COUNT && tries < 40_000; tries++) {
    const x = rand() * WIDTH_KM;
    const y = rand() * HEIGHT_KM;
    if (phoneFits(x, y, placed, infra)) placed.push({ x, y });
  }

  // Deterministyczne ID (format AEG-XXXX-XXXX, hex) i podpisy wg dzielnicy.
  let seed = 0x5eed1234;
  const hex4 = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 16).toString(16).toUpperCase().padStart(4, '0');
  };
  const counters: Record<string, number> = {};
  return placed.map((p) => {
    const { lat, lon } = toLatLon(p.x, p.y);
    if (p.id) return n(p.id, p.label!, 'CITIZEN_PHONE', lat, lon);
    const d = titleCase(nearestDistrict(lat, lon).name);
    counters[d] = (counters[d] ?? 0) + 1;
    return n(`AEG-${hex4()}-${hex4()}`, `Telefon · ${d} ${counters[d]}`, 'CITIZEN_PHONE', lat, lon);
  });
}

const GATEWAYS = buildGateways();

export const DEMO_NODES: MeshNode[] = [
  n(COMMAND_CENTER_ID, 'Sztab Kryzysowy (Żoliborz)', 'COMMAND_CENTER', CC_POS.lat, CC_POS.lon),
  ...GATEWAYS,
  ...buildPhones(GATEWAYS),
];
