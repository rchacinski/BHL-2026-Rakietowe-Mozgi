# OmniNode · Cyfrowa Tarcza

**Best Hacking League 2026 — Software Track „Cyfrowa Tarcza: Systemy Odporne na Kryzys”**

> **Główny pomysł: komunikacja bez internetu.** Wiadomości przechodzą z telefonu przez Bluetooth do najbliższej bramy LoRa 868 MHz, a bramy niosą je przez całe miasto — bez masztów komórkowych, bez chmury i bez serwera w internecie. To jest klucz projektu; pozostałe funkcje są zbudowane na tej łączności.

**Założenie:** zakładamy dostęp do **optymalnie rozstawionej sieci bram LoRa**, która pokrywa całe miasto (regularna siatka; w demo 20 bram co 3,5 km przy zasięgu 4,5 km, każda w zasięgu sąsiednich).

Offline-first system komunikacji kryzysowej: obywatele zgłaszają zagrożenia i piszą szyfrowane wiadomości przez hybrydową sieć **BLE (telefon↔telefon) + LoRa 868 MHz (bramy)**, a Sztab Kryzysowy odsiewa fałszywe alarmy i rozsyła **podpisane cyfrowo alerty**, które zapalają czerwone strefy na mapach obywateli — bez internetu.

**Pełna dokumentacja projektu (rozwiązania, technologie, testy, ograniczenia, odniesienie do kryteriów oceny): [`docs/DOKUMENTACJA.md`](docs/DOKUMENTACJA.md).**

Repozytorium jest scaleniem pracy 4 agentów (podział w [`docs/workload_distribution.md`](docs/workload_distribution.md)). Co i dlaczego zmieniono przy scalaniu: [`MERGE_NOTES.md`](MERGE_NOTES.md).

---

## Szybki start

```bash
npm install
npm run dev:all      # router mesh (ws :8080) + aplikacja (http://localhost:5173)
```

Albo osobno: `npm run server` i `npm run dev`. **Sam `npm run dev` też działa** — bez routera aplikacja przełącza się na symulator sieci w przeglądarce (te same węzły, te same reguły).

Po uruchomieniu pojawia się **ekran logowania**:

| Rola | Logowanie | Co widzi |
|---|---|---|
| Obywatel | tylko imię | aplikacja obywatela: mapa, wiadomości, profil (QR) |
| Sztab kryzysowy | `sztab` / `sztab2026` (konto demo, offline) | pulpit Sztabu + symulator sieci mesh |

Sesja jest per karta przeglądarki, więc obok siebie można mieć kartę obywatela i kartę Sztabu.
Żeby karty wymieniały pakiety między sobą, uruchom router (`npm run dev:all`); sam `npm run dev`
ma osobny symulator w każdej karcie. Motyw: ciemny domyślnie, przełącznik słońce/księżyc.

| Adres | Widok |
|---|---|
| `?mesh=local` | Wymuś symulator w przeglądarce |
| `?mesh=ws://192.168.1.10:8080` | Wymuś konkretny router |

**Protokół wysyłania:** węzeł nie ma limitu nadawania — duty-cycle jest tylko zliczany, nie blokuje transmisji.
Czat obywatela ma limit: maks. 5 wiadomości na minutę i 170 B na wiadomość.

**Tryb offline (Service Worker):** `npm run build && npm run preview` → `http://localhost:4173`. Otwórz raz online, potem działa w trybie samolotowym.

**Testy:** `npm test` (protokół, krypto, baza offline, router, trasowanie, klient WS — wszystko na `node:test` przez `tsx`). **Typy:** `npm run typecheck`.

---

## Mapa offline

- Mapa to **OpenStreetMap** w postaci kafli wektorowych z **OpenFreeMap** (darmowe, bez klucza, wolno je przechowywać offline), renderowana przez MapLibre — ulice, budynki, Wisła i nazwy po polsku, jak w zwykłej aplikacji z mapami. Sztab, symulator i obywatel korzystają z tej samej mapy.
- **Pobranie przed kryzysem:** Profil → „Mapa Warszawy offline” → **Pobierz** (albo od razu na ekranie „Twoje miejsca”). Zapisuje Warszawę do zoomu 14 (+ czcionki i ikony, oba motywy, ok. 30–60 MB) w Cache Storage `aegis-map-v1`. Bez internetu mapa czyta wyłącznie z tej pamięci (`src/map/offlineMap.ts`); co nie zostało pobrane, jest puste.
- **Pozycja:** telefon używa GPS (`watchPosition`) — wymaga HTTPS (na telefonie `https://<laptop>:5173`). Węzeł obywatela w sieci przesuwa się razem z nim.

## Trasowanie (kto dostaje paczkę)

Zgłoszenia i wiadomości **nie są już rozsyłane do całej sieci** (`src/network/routing.ts`, używane i przez symulator w przeglądarce, i przez router `server/`):

1. **Bluetooth (telefon↔telefon) służy tylko do najszybszego dotarcia do najbliższej bramy LoRa** — najmniej przeskoków. Nie szukamy nim adresata.
2. **Bramy LoRa** prowadzą paczkę dalej najkrótszą drogą po szkielecie bram:
   - zgłoszenie zagrożenia → Sztab,
   - wiadomość prywatna / potwierdzenie → brama najbliższa **miejscu, w którym adresat najpewniej teraz jest**. Każdy użytkownik przy pierwszym uruchomieniu podaje swoje miejsca: **dom (wymagany)**, szkoła, praca (wyszukiwarka adresów — wymaga internetu, albo wskazanie na mapie offline / GPS). W dni robocze 8–16 najpierw szkoła/praca, poza tym dom.
3. Brama docelowa szuka adresata w swoim zasięgu i do 3 przeskoków Bluetooth dalej. Nie ma go → następne miejsce. Nie ma nigdzie → ostatnia pozycja, którą telefon adresata zgłosił sieci. Dopiero gdy i tam go nie ma, wiadomość **czeka w bramie** (Store & Forward) i zostanie doręczona, gdy adresat się pojawi.
   - Skrót: adresat tuż obok nadawcy (np. dwie osoby w tej samej sali) — doręczenie od razu, bez szukania po miejscach.
4. Brak drogi do jakiejkolwiek bramy → telefon trzyma paczkę i ponawia trasę po każdej zmianie sieci. Awaria bramy w trakcie → trasa liczona od nowa.

Nadaje tylko węzeł na trasie, do jednego następnika — jedna wiadomość to kilka transmisji zamiast setek. Rozgłaszane do wszystkich są wyłącznie podpisane alerty i zmiany zasobów Sztabu (oraz wiadomości do adresata, którego router nie zna).

---

## Scenariusz demo (5 minut)

1. Karta obywatela: pierwsze uruchomienie → **Twoje miejsca** (dom wymagany) i **Pobierz** mapę Warszawy.
2. Karta Sztabu → **Symulator sieci** → panel **Prezentacja: pojedyncza paczka**:
   - „Zgłoszenie → Sztab”: telefon (zaznaczony albo Ursynów) → Bluetooth do najbliższej bramy → LoRa → Sztab, w zwolnionym tempie; karta „Przebieg” pokazuje każdy przeskok.
   - „Wiadomość → Anna”: bramy szukają Anny wg jej miejsc (dom przy Politechnice, praca w szpitalu na Banacha) i pory dnia.
3. Kliknij bramę na trasie (awaria) i wyślij jeszcze raz — paczka idzie objazdem. „Napraw wszystkie” przywraca bramy.
4. W telefonie: **ZGŁOŚ ZAGROŻENIE** → zgłoszenie trafia do pulpitu Sztabu; klastrowanie liczy unikalnych nadawców.
5. W panelu zgłoszeń Sztabu **Wyślij alert** → alert P0 podpisany Ed25519 → czerwony baner i strefa u obywatela.
6. **Wiadomości** → rozmowa z Anną → wiadomość. Przekaźniki widzą tylko szyfrogram; telefon Anny odszyfrowuje, odsyła ACK (status „Dostarczono”) i odpisuje.

Przed prezentacją wyczyść stan Sztabu przyciskiem ⟲ w panelu Triage (localStorage `aegis.command.v1`).

---

## Technologie

TypeScript · React 18 · Tailwind CSS 4 · Vite 8 · Service Worker (PWA) · Dexie / IndexedDB · MapLibre GL + OpenStreetMap (OpenFreeMap) offline · tweetnacl (Ed25519, X25519, XSalsa20-Poly1305) · qrcode.react + html5-qrcode · Node.js + ws (router mesh) · serialport / Web Serial (opcjonalny sprzęt LoRa) · node:test + tsx. Szczegóły i uzasadnienie: [`docs/DOKUMENTACJA.md`](docs/DOKUMENTACJA.md#5-wykorzystane-technologie).

---

## Architektura

```
┌──────────────────────── przeglądarka (PWA) ────────────────────────┐
│  citizen/ (Agent 3)        command/ + visualizer/ (Agent 4)         │
│     │  CitizenView               CommandCenterView, MeshVisualizer  │
│     ▼                                   │                           │
│  shell/useCitizenBridge ──────┐         │                           │
│  shell/demoPeers              ▼         ▼                           │
│                         visualizer/meshBus  ── LOCAL_SIM (fallback) │
│                               │                                     │
│  protocol/ (Agent 1): packetCodec · crypto · deduplicator           │
│  db/ (Agent 1): offlineStore (Dexie / IndexedDB)                    │
└───────────────────────────────┼─────────────────────────────────────┘
                                │ WebSocket /mesh (Vite proxy → :8080)
┌───────────────────────────────▼─────────────────────────────────────┐
│ server/ (Agent 2): router mesh — trasowanie BLE→LoRa, TTL, LRU,     │
│ 4 kolejki QoS, duty cycle ETSI (wzór Semtech), Store-and-Forward    │
│ (epidemic routing), Kill Switch, most USB LoRa (serialport)         │
│ src/network/ (Agent 2): frameHeader (walidacja ramek), meshClient   │
└─────────────────────────────────────────────────────────────────────┘
```

- **Jedna topologia** (`src/components/visualizer/demoTopology.ts`): 20 bram LoRa w regularnej siatce sześciokątnej co 3,5 km (szkielet LoRa do 4,5 km → każda brama widzi tylko najbliższy pierścień), 150 telefonów rozrzuconych losowo ze stałym ziarnem (min. 750 m od siebie, poza Wisłą, ikonami i podpisami bram) i Sztab `CC-WAW`. Używają jej i symulator w przeglądarce, i router.
- **Każdy telefon z aplikacją = osobny węzeł** w routerze (ID węzła = identyfikator użytkownika `AEG-XXXX-XXXX`, pozycja z GPS albo z domu). Dzięki temu wiadomości między dwoma prawdziwymi telefonami mają skąd i dokąd iść. Przeskok w sieci trwa 650 ms (`HOP_DELAY_MS`), żeby paczkę było widać.
- **Jedna tabela limitów protokołu** (`src/shared/protocolLimits.ts`) dla kodeka, routera i liczników w UI.
- **Kontrakt** `src/shared/contracts.ts` — bez zmian względem `workload_distribution.md`.

---

## Protokół OMNI-BIN-v1

Nagłówek 36 B, big-endian, maks. ramka 255 B.

| Offset | B | Pole | Uwagi |
|---|---|---|---|
| 0 | 1 | Version / Type | `(type << 4) \| version` |
| 1 | 1 | Priority / TTL | `(ttl << 2) \| priority` — **jedyny bajt zmieniany przez przekaźniki** |
| 2 | 8 | Packet_ID | 64-bit, deduplikacja (LRU 5000) |
| 10 | 6 | Sender_ID | `AEG-XXXX-XXXX` → `AE 01 xx xx xx xx`; ID węzłów ≤ 6 znaków ASCII bezstratnie |
| 16 | 6 | Target_ID | `FF×6` = broadcast |
| 22 | 4 | Timestamp | uint32, sekundy |
| 26 / 30 | 4+4 | Lat / Lon | int32 × 1e6 |
| 34 | 1 | Subtype | HazardCode / ResourceCode |
| 35 | 1 | Payload_Len | limit zależny od typu ↓ |
| 36 | N | Payload | |
| 36+N | 0/64 | Podpis | Ed25519 Sztabu |

| Typ | Payload | Max N | Podpis |
|---|---|---|---|
| GLOBAL_ALERT (P0) | tekst UTF-8 | 150 | 64 B, wymagany |
| HAZARD_REPORT (P1) | notatka UTF-8 | 64 | — |
| RESOURCE_UPDATE (P2) | `W1:DEPLETED` (`ACTIVE`/`LOW`/`DEPLETED`) | 32 | 64 B od Sztabu (niepodpisane są ignorowane przez telefony) |
| P2P_DM (P3) | surowe bajty: nonce 24 B ‖ NaCl box (MAC 16 B + ≤170 B tekstu) | 210 | — (MAC w boxie) |
| ACK | surowe 8 B Packet_ID potwierdzanej wiadomości | 8 | — |

Przykładowe rozmiary: zgłoszenie z krótką notatką ≈ 50–60 B (JSON ≈ 300+ B, −80%); podpisany alert ≈ 150–250 B.

**Airtime LoRa** — wzór Semtech AN1200.13 (SF7–SF12, BW 125 kHz, CR 4/5): ramka 50 B przy SF9 ≈ 329 ms. Budżet ETSI EN 300 220: 36 s/h (1%) dla P1–P3, osobne 360 s/h (10%, 869,4–869,65 MHz) dla alertów P0.

---

## Bezpieczeństwo

- **Tożsamość zamiast MAC:** przy pierwszym uruchomieniu powstają klucze Ed25519 + X25519; ID = odcisk klucza (`AEG-XXXX-XXXX`). Kontakt dodaje się przez QR / kod zaproszenia z pełnym kluczem publicznym; aplikacja sprawdza, że ID pasuje do klucza.
- **E2EE wiadomości:** NaCl box (X25519 + XSalsa20-Poly1305). Przekaźniki i bramy przenoszą szyfrogram „na ślepo”.
- **Podpisane alerty i zasoby:** Ed25519 nad **całą ramką z wyzerowanym bajtem TTL** — przekaźnik może zmniejszać TTL, ale podmiana tekstu, lokalizacji, typu czy czasu unieważnia podpis. Weryfikacja fail-closed na każdym odbiorcy.
- **Odporność na fałszywe zgłoszenia:** klastrowanie (ta sama kategoria, ≤ 250 m, ≤ 30 min) liczy *unikalnych* nadawców; auto-awans tylko oznacza incydent, alert zawsze wymaga decyzji dyspozytora.
- **Znane ograniczenia (uczciwie dla jury):** atak Sybil (nowy klucz jest darmowy), 32-bitowe ID użytkownika (kolizje możliwe przy dużej skali), Packet_ID nie jest jeszcze wyliczany z treści ramki, klucz prywatny Sztabu w demo jest w kodzie (produkcyjnie: HSM).

---

## Co jest symulowane, a co prawdziwe

| Prawdziwe | Symulowane |
|---|---|
| Kodowanie binarne, kryptografia, baza IndexedDB, Service Worker | Łącza radiowe BLE/LoRa (router w Node albo symulator w przeglądarce) |
| Router: trasowanie (BLE → brama → LoRa → miejsca adresata), TTL, kolejki QoS, budżet duty cycle | Pozycje telefonów (wirtualna siatka + Twój z GPS) |
| Weryfikacja podpisów i E2EE na każdym węźle | „Znajomi” Anna i Marek (shell/demoPeers.ts) — z prawdziwymi kluczami |

Prawdziwy sprzęt: `OMNINODE_SERIAL_PORT=COM5 npm run server:start` podpina płytkę ESP32 + SX126x (ramki hex, 115200 bd) do węzła `GW-SRD`; w przeglądarce Web Serial w `meshClient.connectPhysicalLoRaUSB()`. Szczegóły: [`server/README.md`](server/README.md).

---

## Struktura

```
server/                 router mesh (Agent 2) + testy
src/shared/             contracts.ts (kontrakt zespołu), protocolLimits.ts
src/protocol/           packetCodec, crypto, deduplicator (Agent 1) + testy
src/db/                 offlineStore — Dexie (Agent 1) + testy
src/network/            routing (trasowanie), frameHeader, meshClient, meshProtocol (Agent 2) + testy
src/map/                mapa offline: OpenFreeMap/OSM w Cache Storage, BaseMap (MapLibre)
src/components/citizen/ aplikacja obywatela (Agent 3)
src/components/command/ Sztab Kryzysowy (Agent 4)
src/components/visualizer/  graf sieci, meshBus, symulator w przeglądarce (Agent 4)
src/components/shell/   klej integracyjny: useCitizenBridge, demoPeers, integrations
public/                 sw.js (offline), manifest, ikona
docs/                   oryginalne specyfikacje i notatki zespołu
AGENTS.md               specyfikacja v2 dla agentów kodujących
```

## Telefony w sieci lokalnej

Laptop i telefony w jednej sieci (np. hotspot), internet niepotrzebny. Raz: `npm run cert` (certyfikat dla `localhost` i bieżących adresów IP laptopa — po zmianie sieci wygeneruj ponownie). Potem `npm run dev:all` i na telefonie `https://<IP-laptopa>:5173`. Ostrzeżenie „połączenie nie jest prywatne” omijamy raz: iPhone — „Pokaż szczegóły” → „odwiedź tę witrynę”; Android — „Zaawansowane” → „Przejdź do strony”. HTTPS jest potrzebne do kamery (QR), GPS, trybu offline i mapy offline; router działa przez `wss://<host>/mesh`. Na laptopie bez certyfikatu: `npm run dev:http`.
