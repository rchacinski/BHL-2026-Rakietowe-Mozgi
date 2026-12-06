Aby 4 osoby mogły pracować równolegle bez konfliktów w Gicie (merge conflicts) i bez blokowania się nawzajem, najważniejszy jest **sztywny kontrakt danych (interfejsy TypeScript + struktura pakietu binarnego)** w pliku `src/shared/contracts.ts`.

### Krok 0: Synchronizacja przed startem (5 minut dla całego zespołu)

Jedna osoba zakłada repozytorium (Vite + React + TypeScript + Tailwind + Express/WS), wrzuca poniższy plik `src/shared/contracts.ts` jako pierwszy commit i wypycha na `main`. Od tego momentu każdy pracuje na swoim branchu (`feat/agent-1-protocol`, `feat/agent-2-backend`, `feat/agent-3-citizen`, `feat/agent-4-command-viz`) wyłącznie we własnym katalogu.

```typescript
// src/shared/contracts.ts — WSPÓLNY KONTRAKT DLA WSZYSTKICH 4 AGENTÓW (NIE MODYFIKOWAĆ BEZ ZGODY ZESPOŁU)

export enum MsgType {
  GLOBAL_ALERT = 0x1,
  HAZARD_REPORT = 0x2,
  RESOURCE_UPDATE = 0x3,
  P2P_DM = 0x4,
  ACK = 0x5,
}

export enum Priority {
  CRITICAL = 0, // Alerty globalne służb
  HIGH = 1,     // Zgłoszenia zagrożeń obywateli
  MEDIUM = 2,   // Aktualizacje zasobów (woda, prąd, schrony)
  LOW = 3,      // Prywatne wiadomości P2P
}

export enum HazardCode {
  FLOOD = 0x01,
  FIRE = 0x02,
  POWER_OUTAGE = 0x03,
  MEDICAL_EMERGENCY = 0x04,
  ROAD_BLOCKED = 0x05,
}

export enum ResourceCode {
  WATER = 0x10,
  GENERATOR = 0x11,
  SHELTER = 0x12,
  MEDICAL_POINT = 0x13,
}

export interface DecodedPacket {
  version: number;
  type: MsgType;
  priority: Priority;
  ttl: number;
  packetId: string;   // 16-znakowy hex (64-bit hash)
  senderId: string;   // np. "AEG-7F9A-3C12"
  targetId: string;   // "BROADCAST" lub ID odbiorcy
  timestamp: number;  // Unix seconds
  lat: number;
  lon: number;
  subtype: number;    // HazardCode lub ResourceCode
  payloadText: string;
  rawByteLength: number;
  isVerifiedSignature?: boolean;
}

export interface MeshNode {
  id: string;
  label: string;
  type: 'CITIZEN_PHONE' | 'LORA_GATEWAY' | 'COMMAND_CENTER';
  lat: number;
  lon: number;
  online: boolean;
  airtimeUsedMs: number; // z limitu 36000 ms/h (ETSI 1% Duty Cycle)
}

export interface PacketHopEvent {
  packetId: string;
  fromNodeId: string;
  toNodeId: string;
  ttlRemaining: number;
  priority: Priority;
  linkType: 'BLE_P2P' | 'LORA_868MHZ';
  timestamp: number;
}

```

---

### Podział na 4 Agentów (Gotowe prompty do wklejenia)

#### AGENT 1: Protokół Binarny, Kryptografia i Baza Offline (`src/core/`)

**Właściciel katalogów:** `src/protocol/*`, `src/db/*`
**Cel:** Zbudowanie silnika niskopoziomowego (kodowanie pakietów do bajtów, szyfrowanie E2EE, podpisy cyfrowe Centrali, baza IndexedDB z danymi startowymi Warszawy).

```markdown
# ROLE: AGENT 1 — BINARY PROTOCOL, CRYPTOGRAPHY & OFFLINE STORAGE ENGINEER
**Owned Directories:** `src/protocol/`, `src/db/`
**Contract:** Import types strictly from `src/shared/contracts.ts`. Do NOT touch UI components or server files.

## YOUR TASKS:
1. **Binary Packet Codec (`src/protocol/packetCodec.ts`):**
   - Implement `encodePacket(packet: Omit<DecodedPacket, 'rawByteLength'>, signatureOrMac?: Uint8Array): Uint8Array` and `decodePacket(buffer: Uint8Array): DecodedPacket` using `DataView` and `TextEncoder`/`TextDecoder`.
   - Pack headers strictly into binary layout: Version+Type (1B), Priority+TTL (1B), PacketID (8B), SenderID (6B), TargetID (6B), Timestamp (4B), Lat*1e6 (4B int32), Lon*1e6 (4B int32), Subtype (1B), PayloadLen (1B), UTF-8 Payload (NB), AuthTag/Sig (16B or 64B).
   - Provide a helper `estimateJsonSize(packet)` vs `rawByteLength` to demonstrate 85%+ bandwidth reduction over LoRa.

2. **Cryptographic Identity & E2EE (`src/protocol/crypto.ts`):**
   - Use `tweetnacl` and `tweetnacl-util`.
   - Implement `getOrCreateIdentity()` persisted in `localStorage`/`IndexedDB`: generates `Ed25519` signing keypair + `X25519` box keypair, derives human-readable `senderId` (`AEG-XXXX-XXXX`).
   - Implement `encryptP2PMessage(plaintext: string, recipientPubKeyBase64: string, mySecretKey: Uint8Array)` and `decryptP2PMessage(...)`.
   - Include a hardcoded demo `COMMAND_CENTER_PUBLIC_KEY` (and matching demo private key for the Command Center role) with `signGlobalAlert(text)` and `verifyGlobalAlert(text, sig)` so spoofed alerts are rejected.

3. **Offline-First Database (`src/db/offlineStore.ts`):**
   - Use `Dexie.js` (IndexedDB) with tables: `messages`, `reports`, `resources`, `contacts`, `outboundQueue`, `seenPacketIds`.
   - Implement `seedInitialWarsawData()` on first boot: populate 8 realistic emergency resources in Warsaw (Water points at Politechnika Warszawska, Stadion Narodowy, Metro Centrum; Generators at Szpital Banacha, Szpital Praski; Shelters) and 2 pre-configured demo contacts so the app works immediately offline.
   - Export clean React hooks or async repository functions (`saveIncomingPacket`, `enqueueOutboundPacket`, `getActiveResources`, `getVerifiedReports`).

```

---

#### AGENT 2: Backend Mesh Router, Symulator LoRa i Klient Sieciowy (`server/` + `src/network/`)

**Właściciel katalogów:** `server/*`, `src/network/*`
**Cel:** Zbudowanie wirtualnego eteru LoRa + P2P BLE, routingu wieloskokowego (multi-hop) z TTL, kolejkowania QoS, symulacji awarii węzłów oraz mostu WebSocket/WebSerial.

```markdown
# ROLE: AGENT 2 — MESH ROUTING ENGINE, LORA SIMULATOR & NETWORK TRANSPORT
**Owned Directories:** `server/`, `src/network/`
**Contract:** Import types strictly from `src/shared/contracts.ts`. Do NOT touch UI views (`src/components/`) or `src/protocol/`.

## YOUR TASKS:
1. **Mesh Network Simulator & WebSocket Server (`server/index.ts`, `server/meshSimulator.ts`):**
   - Create a Node.js + `ws` server on port `8080` accepting binary `Uint8Array` frames and JSON control events (`REGISTER_NODE`, `TOGGLE_NODE_STATUS`, `TOPOLOGY_SNAPSHOT`).
   - Pre-seed 5 virtual LoRa 868 MHz Relay Gateways across Warsaw (Śródmieście, Praga-Północ, Mokotów, Wola, Ursynów) + 1 Command Center node.
   - **Hybrid Routing Logic:**
     - Calculate Haversine distance between nodes.
     - `CITIZEN_PHONE` $\leftrightarrow$ `CITIZEN_PHONE` connects via `BLE_P2P` if distance $\le 1.5\text{ km}$ (simulating mobile mesh relay).
     - `CITIZEN_PHONE` $\leftrightarrow$ `LORA_GATEWAY` connects if distance $\le 3.0\text{ km}$.
     - `LORA_GATEWAY` $\leftrightarrow$ `LORA_GATEWAY` / `COMMAND_CENTER` connects via `LORA_868MHZ` if distance $\le 8.0\text{ km}$.
   - **Resilience & Duty Cycle:**
     - Enforce `seenPackets` deduplication per node and decrement `ttl` on every hop (drop if `ttl <= 0`).
     - Track simulated airtime (`~65 ms` per 50-byte SF9 LoRa packet) against the `36,000 ms/hour` ETSI limit.
     - Broadcast `PacketHopEvent` messages to all connected clients with a `250ms` visual delay per hop so the UI can animate packets jumping in real time.
     - Support `TOGGLE_NODE_STATUS(nodeId, online: boolean)` so killing a LoRa Gateway forces traffic to reroute through P2P phones or remaining gateways.

2. **Client Mesh Transport (`src/network/meshClient.ts`):**
   - Implement a resilient WebSocket client with auto-reconnect and an **Offline Queue Flush** mechanism: when `navigator.onLine` is false or socket is disconnected, packets stay queued locally; upon reconnection, flush in strict `Priority` order (`CRITICAL` $\rightarrow$ `HIGH` $\rightarrow$ `MEDIUM` $\rightarrow$ `LOW`).
   - Add optional **Web Serial API** hook (`connectPhysicalLoRaUSB()`) to send/receive hex-encoded binary frames if an ESP32 LoRa board is plugged into USB.

```

---

#### AGENT 3: Aplikacja Obywatela — Mapa Offline, Zgłoszenia i Szyfrowany Czat P2P

**Właściciel katalogów:** `src/components/citizen/*`
**Cel:** Zbudowanie interfejsu mobilnego o wysokim kontraście (max 2 kliknięcia do akcji kryzysowej), offline'owej mapy taktycznej oraz czatu P2P ze skanerem/generatorem QR.

```markdown
# ROLE: AGENT 3 — CITIZEN EMERGENCY APP UI & OFFLINE TACTICAL MAP
**Owned Directories:** `src/components/citizen/`
**Contract:** Import types from `src/shared/contracts.ts`, storage hooks from `src/db/offlineStore.ts`, crypto from `src/protocol/crypto.ts`, and sender from `src/network/meshClient.ts`.

## YOUR TASKS:
Build a mobile-first, high-contrast dark mode interface (`CitizenView.tsx`) optimized for emergency readability (large buttons $\ge 48\text{px}$, clear status badges, zero clutter):

1. **Emergency Action Hub & Global Alert Banner:**
   - Top persistent banner if a verified `GLOBAL_ALERT` (`PRIO_0`) is active (red/amber high-contrast alert with distance from user and evacuation instructions).
   - 3-tab bottom/top navigation: `MAPA & ZGŁOSZENIA`, `ZNAJOMI P2P`, `MÓJ STATUS / QR`.

2. **Offline Tactical Map (`src/components/citizen/CrisisMap.tsx`):**
   - Use `MapLibre GL JS` (with offline-capable vector/canvas fallback grid of Warsaw streets/Vistula river so it NEVER shows a blank white screen even with zero internet).
   - Plot color-coded pins from `offlineStore`:
     - Green/Cyan: Water Points, Generators, Shelters, Medical Aid (with status: `AKTYWNY` / `WYCZERPANY`).
     - Red/Orange: Verified Danger Zones (with radius circle).
   - **"ZGŁOŚ ZAGROŻENIE" (Report Hazard) Drawer (2 clicks):** User picks Hazard Type (Zalanie, Pożar, Brak prądu, Ranni, Blokada drogi), adds optional 1-line note, auto-attaches GPS (or map click pin), encodes as `PRIO_1` binary packet, and dispatches via `meshClient`.

3. **Encrypted Friends & Store-and-Forward Chat (`src/components/citizen/ContactsChat.tsx`):**
   - Display user's `AEG-XXXX-XXXX` ID and QR code (`qrcode.react`) + "Dodaj znajomego" modal (paste Public Key / ID or 1-click "Dodaj przykładowego znajomego do demo").
   - Encrypted P2P chat interface showing per-message mesh delivery states: `W kolejce offline (Store & Forward)` $\rightarrow$ `Wysłano w sieć Mesh` $\rightarrow$ `Dostarczono (ACK)`.

```

---

#### AGENT 4: Panel Sztabu Kryzysowego, Wizualizator Sieci Mesh i Główny Layout

**Właściciel katalogów:** `src/components/command/*`, `src/components/visualizer/*`, `src/App.tsx`
**Cel:** Zbudowanie panelu dyspozytorskiego z odsiewaniem fałszywych alarmów, interaktywnego grafu sieci z „wyłącznikiem węzłów” (Kill Switch) dla jury oraz głównego przełącznika ról.

```markdown
# ROLE: AGENT 4 — CRISIS COMMAND CENTER, LIVE MESH VISUALIZER & APP SHELL
**Owned Directories:** `src/components/command/`, `src/components/visualizer/`, `src/App.tsx`
**Contract:** Import types from `src/shared/contracts.ts`, storage/codec from `src/db/` and `src/protocol/`, and network events from `src/network/meshClient.ts`.

## YOUR TASKS:
1. **Crisis Command Center Dashboard (`src/components/command/CommandCenterView.tsx`):**
   - **Smart Triage & Deduplication Engine:** Group incoming `HAZARD_REPORT` packets within `250m` and `30 min` of the same `HazardCode`. Display confidence badges:
     - `1 zgłoszenie` $\rightarrow$ `NIEZWERYFIKOWANE`
     - `2 zgłoszenia` $\rightarrow$ `PRAWDOPODOBNE`
     - `3+ zgłoszeń od różnych ID` $\rightarrow$ `POTWIERDZONE ZAGROŻENIE` (auto-verified).
   - Dispatcher actions on each cluster: **"Zatwierdź i wyślij na mapy"** or **"Odrzuć (Fałszywy alarm)"**.
   - **Global Alert Broadcaster:** Form to compose an official emergency alert, pick danger coordinates on a mini-map, sign it cryptographically (`PRIO_0`), and broadcast to all nodes.
   - **Resource Status Control:** Quick toggles to update water/generator availability (`PRIO_2`).

2. **Live Mesh Topology & Resilience Visualizer (`src/components/visualizer/MeshVisualizer.tsx`):**
   - Render an interactive 2D tactical map/graph (HTML5 Canvas or SVG) showing all `MeshNode`s (Citizen Phones, LoRa Gateways, Command Center) and active wireless links (`BLE_P2P` dashed cyan lines, `LORA_868MHZ` solid amber lines).
   - **Live Packet Hop Animation:** Listen to `PacketHopEvent` stream and animate glowing pulses traveling along edges with `TTL` and `Priority` labels.
   - **Interactive Node Kill Switch:** Clicking any `LORA_GATEWAY` toggles it `OFFLINE` (simulating blackout/destruction) via `TOGGLE_NODE_STATUS`, visually turning the node red and forcing packets to reroute via P2P phone hops.
   - **Bandwidth & Duty Cycle Inspector Widget:** Live comparison bar showing `JSON Payload (~320 B)` vs `OMNI-BIN-v1 (~44 B)` and current LoRa 868 MHz Duty Cycle usage (`ms / 36,000 ms`).

3. **Unified Demo App Shell (`src/App.tsx`):**
   - Top tactical header with instant Role Switcher tabs:
     - `[1] APLIKACJA OBYWATELA`
     - `[2] SZTAB KRYZYSOWY`
     - `[3] SYMULATOR SIECI MESH (LIVE)`
   - Include a **"Split-Screen Demo Mode"** button that renders Citizen View on the left and Mesh Visualizer / Command Center on the right on a single wide screen for the 5-minute jury presentation.

```

---

### Harmonogram pracy zespołu do 12:00 (niedziela)

* **Teraz – 01:00:** Krok 0 (repo + `contracts.ts`), równoległa praca wszystkich 4 agentów na własnych katalogach.
* **01:00 – 02:30:** Pierwszy merge do `main` i integracja (Agent 1 + 2 spinają kodowanie binarne z WebSocketem, Agent 3 + 4 podpinają dane z `offlineStore`).
* **02:30 – 08:00:** Szlifowanie UI, dodanie trybu Split-Screen pod prezentację, test scenariusza awarii (odłączenie internetu + wyłączenie przekaźnika LoRa).
* **08:00 – 11:00:** Wygenerowanie `README.md` (wymagana dokumentacja techniczna) oraz przygotowanie prezentacji multimedialnej.


* **Do 11:45:** Wysłanie prezentacji na maila organizatorów (`katarzyna.kowalska@best.pw.edu.pl`).


* **12:00:** Zamrożenie kodu na GitHubie.