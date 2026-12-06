// Trasowanie OmniNode (zamiast zalewania całej sieci każdą wiadomością).
//
//  1. Bluetooth (telefon → telefon) służy TYLKO do jak najszybszego dotarcia do najbliższej
//     bramy LoRa — najmniej przeskoków, nie szukamy nim adresata.
//  2. Bramy LoRa (szkielet sieci) prowadzą paczkę do celu:
//       • zgłoszenie → Sztab,
//       • wiadomość prywatna / potwierdzenie → brama najbliższa miejscu, w którym adresat
//         najpewniej teraz jest (dom / szkoła / praca — podane przez użytkownika, wymagane).
//         Kolejność zależy od pory: w dni robocze 8–16 najpierw szkoła/praca, poza tym dom.
//  3. Brama docelowa szuka adresata w swojej okolicy (zasięg bramy + krótki odcinek Bluetooth).
//     Nie ma go przy pierwszym miejscu → próbuje następnego. Nie ma nigdzie → paczka czeka
//     w bramie pierwszego miejsca (Store & Forward) i zostanie doręczona, gdy adresat się pojawi.
//  Skróty: brama, do której dotarł nadawca, najpierw sprawdza własną okolicę (adresat obok nadawcy,
//  np. dwie osoby w tym samym budynku). Po miejscach — ostatnia pozycja, którą telefon adresata
//  zgłosił sieci; dopiero potem czekanie.
//  Alerty Sztabu (do wszystkich) nadal rozchodzą się do każdego — to jedyny przypadek rozgłaszania.
//
// Moduł jest czysty (bez DOM), używany przez symulator w przeglądarce i testy.

export type PlaceKind = 'home' | 'school' | 'work';

export interface Place {
  kind: PlaceKind;
  /** Adres lub opis podany przez użytkownika. */
  label: string;
  lat: number;
  lon: number;
}

export const PLACE_LABEL: Record<PlaceKind, string> = { home: 'Dom', school: 'Szkoła', work: 'Praca' };

export interface RouteNode {
  id: string;
  type: 'CITIZEN_PHONE' | 'LORA_GATEWAY' | 'COMMAND_CENTER';
  lat: number;
  lon: number;
  online: boolean;
}

export interface RouteLink {
  a: string;
  b: string;
  type: 'BLE_P2P' | 'LORA_868MHZ';
}

/** Ile przeskoków może zrobić brama docelowa, szukając adresata w okolicy. */
export const LOCAL_SEARCH_HOPS = 3;
/** „Tuż obok nadawcy”: zasięg bramy wejściowej + 1 przeskok Bluetooth (albo 2 od telefonu nadawcy). */
export const NEARBY_HOPS = 2;

/** Najbardziej prawdopodobne miejsca adresata teraz: dni robocze 8–16 → szkoła/praca, inaczej dom. */
export function orderPlaces(places: Place[], now = new Date()): Place[] {
  const day = now.getDay();
  const h = now.getHours();
  const daytime = day >= 1 && day <= 5 && h >= 8 && h < 16;
  const rank: Record<PlaceKind, number> = daytime ? { school: 0, work: 1, home: 2 } : { home: 0, work: 1, school: 2 };
  return [...places].sort((a, b) => rank[a.kind] - rank[b.kind]);
}

function distM(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const r = Math.PI / 180;
  const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

export class RoutingGraph {
  private byId = new Map<string, RouteNode>();
  private adj = new Map<string, Array<{ id: string; type: RouteLink['type'] }>>();

  constructor(nodes: RouteNode[], links: RouteLink[]) {
    for (const n of nodes) if (n.online) this.byId.set(n.id, n);
    for (const l of links) {
      const a = this.byId.get(l.a);
      const b = this.byId.get(l.b);
      if (!a || !b) continue;
      (this.adj.get(a.id) ?? this.adj.set(a.id, []).get(a.id)!).push({ id: b.id, type: l.type });
      (this.adj.get(b.id) ?? this.adj.set(b.id, []).get(b.id)!).push({ id: a.id, type: l.type });
    }
    // Deterministycznie: bliżsi sąsiedzi najpierw (przy remisie liczby przeskoków wygrywa krótsza droga).
    for (const [id, list] of this.adj) {
      const me = this.byId.get(id)!;
      list.sort((x, y) => distM(me, this.byId.get(x.id)!) - distM(me, this.byId.get(y.id)!));
    }
  }

  node(id: string) {
    return this.byId.get(id);
  }

  isInfra(id: string) {
    const t = this.byId.get(id)?.type;
    return t === 'LORA_GATEWAY' || t === 'COMMAND_CENTER';
  }

  neighbours(id: string) {
    return this.adj.get(id) ?? [];
  }

  /** BFS z ograniczeniem ruchów; zwraca ścieżkę od `from` do pierwszego węzła spełniającego `goal`. */
  private bfs(from: string, goal: (id: string) => boolean, canStep: (cur: string, next: string) => boolean, maxHops = Infinity): string[] | null {
    if (!this.byId.has(from)) return null;
    if (goal(from)) return [from];
    const prev = new Map<string, string>([[from, '']]);
    let frontier = [from];
    for (let depth = 0; frontier.length && depth < maxHops; depth++) {
      const next: string[] = [];
      for (const cur of frontier) {
        for (const nb of this.neighbours(cur)) {
          if (prev.has(nb.id) || !canStep(cur, nb.id)) continue;
          prev.set(nb.id, cur);
          if (goal(nb.id)) {
            const path = [nb.id];
            for (let p = cur; p; p = prev.get(p)!) path.unshift(p);
            return path;
          }
          next.push(nb.id);
        }
      }
      frontier = next;
    }
    return null;
  }

  /** Telefon → najbliższa (najmniej przeskoków) brama LoRa lub Sztab; po drodze tylko telefony (Bluetooth). */
  pathToBackbone(from: string): string[] | null {
    return this.bfs(
      from,
      (id) => this.isInfra(id),
      (cur) => !this.isInfra(cur), // z bramy nie schodzimy z powrotem do telefonów
    );
  }

  /** Szkielet LoRa: tylko bramy i Sztab. */
  backbonePath(from: string, to: string): string[] | null {
    return this.bfs(
      from,
      (id) => id === to,
      (_cur, next) => this.isInfra(next),
    );
  }

  /** Brama (albo telefon) → adresat w okolicy: zasięg bramy, potem najwyżej kilka przeskoków Bluetooth. */
  localDelivery(fromInfra: string, target: string, maxHops = LOCAL_SEARCH_HOPS): string[] | null {
    return this.bfs(
      fromInfra,
      (id) => id === target,
      (cur, next) => !this.isInfra(next) && (cur === fromInfra || !this.isInfra(cur)),
      maxHops,
    );
  }

  /** Działająca brama najbliższa punktowi (Sztab też jest węzłem LoRa). */
  nearestInfra(p: { lat: number; lon: number }): string | null {
    let best: string | null = null;
    let bestD = Infinity;
    for (const n of this.byId.values()) {
      if (n.type === 'CITIZEN_PHONE') continue;
      const d = distM(n, p);
      if (d < bestD) [best, bestD] = [n.id, d];
    }
    return best;
  }
}

const join = (...parts: Array<string[] | null>) => {
  const out: string[] = [];
  for (const p of parts) {
    if (!p) return null;
    out.push(...(out.length ? p.slice(1) : p));
  }
  return out;
};

export type Destination = { kind: 'node'; nodeId: string } | { kind: 'user'; nodeId: string | null; places: Place[] };

/** Skąd wiadomo, gdzie szukać adresata. */
export type RouteVia = 'nearby' | 'place' | 'lastSeen';

export interface RoutePlan {
  /** Pełna ścieżka od bieżącego węzła (pierwszy element) do miejsca doręczenia lub oczekiwania. */
  path: string[];
  /** true = adresata nie znaleziono: ścieżka kończy się w bramie, gdzie paczka czeka. */
  waits: boolean;
  /** Miejsce adresata, do którego prowadzi trasa (dla wiadomości do osoby). */
  place?: Place;
  via?: RouteVia;
}

/** Na najbliższą bramę: z telefonu przez Bluetooth, z bramy — od razu. */
function toBackbone(g: RoutingGraph, from: string) {
  return g.isInfra(from) ? [from] : g.pathToBackbone(from);
}

/**
 * Plan trasy z bieżącego węzła. `null` = brak drogi do jakiejkolwiek bramy (telefon czeka
 * z paczką — Store & Forward — i próbuje znowu po zmianie sieci).
 */
export function planRoute(g: RoutingGraph, from: string, dest: Destination, now = new Date()): RoutePlan | null {
  if (dest.kind === 'node') {
    if (from === dest.nodeId) return { path: [from], waits: false };
    const up = toBackbone(g, from);
    if (!up) return null;
    const entry = up[up.length - 1];
    const path = join(up, g.isInfra(dest.nodeId) ? g.backbonePath(entry, dest.nodeId) : null);
    return path ? { path, waits: false } : null;
  }

  // Do osoby: najpierw na szkielet LoRa, potem kolejno jej miejsca wg pory dnia.
  if (dest.nodeId && from === dest.nodeId) return { path: [from], waits: false };
  const up = toBackbone(g, from);
  if (!up) return null;
  const entry = up[up.length - 1];
  const target = dest.nodeId;
  // Adresat tuż obok (kilka przeskoków Bluetooth) albo w okolicy bramy, do której dotarł nadawca.
  const direct = target && !g.isInfra(from) ? g.localDelivery(from, target, NEARBY_HOPS) : null;
  if (direct) return { path: direct, waits: false, via: 'nearby' };
  const near = target ? g.localDelivery(entry, target, NEARBY_HOPS) : null;
  if (near) return { path: join(up, near)!, waits: false, via: 'nearby' };

  const ordered = orderPlaces(dest.places, now);
  let firstWait: RoutePlan | null = null;
  const tryAt = (gw: string | null) => {
    const backbone = gw ? g.backbonePath(entry, gw) : null;
    if (!backbone || !gw) return { backbone: null, full: null };
    return { backbone, full: join(up, backbone, target ? g.localDelivery(gw, target) : null) };
  };
  for (const place of ordered) {
    const { backbone, full } = tryAt(g.nearestInfra(place));
    if (!backbone) continue;
    if (full) return { path: full, waits: false, place, via: 'place' };
    firstWait ??= { path: join(up, backbone)!, waits: true, place, via: 'place' };
  }
  // Ostatnia pozycja zgłoszona przez telefon adresata (gdy jest w sieci, ale poza swoimi miejscami).
  const seen = target ? g.node(target) : undefined;
  if (seen) {
    const { full } = tryAt(g.nearestInfra(seen));
    if (full) return { path: full, waits: false, via: 'lastSeen' };
  }
  return firstWait;
}
