Poniżej znajduje się kompletna, szczegółowa specyfikacja (System Prompt / `SPEC.md` / `ARCHITECTURE.md`) przygotowana bezpośrednio do wklejenia dla agentów kodujących (np. Cursor, Windsurf, Claude Code, GitHub Copilot Workspace). Została zoptymalizowana tak, aby dało się zbudować stabilny, imponujący na żywo prototyp w kilka godzin (do finału BHL w niedzielę o 12:00), jednocześnie spełniając wszystkie rygorystyczne wymagania z regulaminu oraz eliminując błędy sprzętowe i protokołowe.

```markdown
# PROJECT SPECIFICATION: OmniNode (CYFROWA TARCZA)
**Context:** Best Hacking League (BHL) 2026 - Software Track ("Cyfrowa Tarcza: Systemy Odporne na Kryzys")
**Objective:** Build a working, offline-first, resilient crisis communication & resource coordination system combining Hybrid P2P/LoRa Mesh networking, cryptographic identity, citizen emergency reporting, offline mapping, and a Crisis Command Center dashboard.

---

## 1. RECOMMENDED TECH STACK (OPTIMIZED FOR 15-HOUR HACKATHON DELIVERY)

Do NOT build native Android/iOS binaries (Gradle/Xcode build times and BLE background restrictions will kill hackathon velocity). Use a **Progressive Web App (PWA) + Node.js/WebSocket Mesh Simulator & Hardware Bridge** architecture. It runs instantly on any laptop and smartphone browser, works 100% offline via Service Workers, and seamlessly bridges to real ESP32 LoRa hardware via Web Serial API or WebSockets if available.

### Frontend (Citizen App + Crisis Command Center in one unified codebase with Role Switcher)
* **Framework:** React 18 + TypeScript + Vite (`vite-plugin-pwa` for full offline caching & Service Worker).
* **Styling & UI:** Tailwind CSS + Lucide React icons. **Mandatory High-Contrast Dark Mode** (OLED battery-saving, high visibility in crisis/smoke conditions, large touch targets $\ge 48\text{px}$).
* **Offline Mapping:** `MapLibre GL JS` + `pmtiles` (or pre-cached GeoJSON/vector style for Warsaw) so maps render with zero internet connection. Include interactive markers for Water Points, Power Generators, Shelters, Medical Aid, and Hazard Zones.
* **Local Offline Database:** `Dexie.js` (IndexedDB wrapper) for persistent local storage of messages, contacts, map pins, and outgoing packet queues (Store-and-Forward / Delay-Tolerant Networking).
* **Cryptography:** `tweetnacl` + `tweetnacl-util` (Ed25519 for digital signatures of Command Center global alerts, X25519 + XSalsa20-Poly1305 for End-to-End Encrypted P2P messaging).
* **QR Code Identity Exchange:** `qrcode.react` & `html5-qrcode` (for scanning a friend's Public Key QR code offline to add them without MAC addresses).

### Backend / Mesh Network Simulation & LoRa Hardware Bridge
* **Runtime:** Node.js + TypeScript + `ws` (WebSockets) / `Socket.io`.
* **Purpose:** Acts as the **Virtual Ether & LoRa Mesh Router** during live demo (simulating multi-hop routing, packet TTL, node failures, duty-cycle packet prioritization, and P2P proximity transfers between phones and LoRa gateways) AND bridges to physical ESP32 LoRa nodes via `serialport` if connected via USB.
* **Optional Firmware (if physical ESP32 + SX1262/SX1276 boards are present):** C++ (PlatformIO / Arduino) using `RadioLib` implementing raw LoRa physical layer (no LoRaWAN overhead) with binary packet framing.

---

## 2. CRITICAL ARCHITECTURAL & PROTOCOL RULES (MUST FOLLOW STRICTLY)

Coding agents MUST adhere to these engineering constraints—do not deviate or use naive cloud-first patterns:

### A. Replacing LoRaWAN & Bypassing the 1% Duty Cycle Bottleneck
* **Rule:** Do NOT implement LoRaWAN (Class A/B/C, JoinEUI, AppKey, or cloud gateways). LoRaWAN requires centralized network servers and imposes heavy header overhead.
* **Protocol Design (`OMNI-BIN-v1`):** Implement a custom, connectionless **Flooding Mesh with Managed Routing & QoS** directly over raw LoRa physical layer + Smartphone BLE/Wi-Fi Direct (simulated via proximity rooms in the Mesh Router).
* **Duty Cycle Mitigation (36s/hour EU 868 MHz ETSI limit):**
  1. **Ultra-Compact Binary Framing:** Never transmit JSON over the radio layer. Serialize all packets into strict fixed/compact byte buffers (max 48–64 bytes per packet) before transmission, and deserialize only at the client edge.
  2. **Strict QoS Priority Queue:** Every node maintains 4 priority queues. Higher priority packets ALWAYS preempt lower priority packets when radio airtime is available:
     * `PRIO_0 (CRITICAL)`: Crisis Command Center Global Alerts & Evacuation Orders.
     * `PRIO_1 (HIGH)`: Citizen SOS & Verified Hazard Reports (flooded roads, downed power lines, fires).
     * `PRIO_2 (MEDIUM)`: Resource Status Updates (water/generator depletion).
     * `PRIO_3 (LOW)`: Private P2P encrypted messages between friends.
  3. **Airtime Budget Tracker:** Track simulated/real airtime usage per node in milliseconds (out of 36,000 ms/hour) and display a live **"Duty Cycle Airtime Budget"** gauge in the UI to prove regulatory compliance and transfer minimization to the jury.

### B. Hybrid Phone-to-Phone (P2P) + LoRa Gateway Architecture
* **Rule:** Smartphones do not have LoRa transceivers. The system operates in two seamless tiers:
  * **Tier 1 (Phone $\leftrightarrow$ Phone Delay-Tolerant Mesh):** Phones exchange encrypted packets directly over short-range P2P (BLE/Wi-Fi Direct abstraction) using Store-and-Forward. Memory footprint per device is capped (e.g., LRU cache of last 5,000 packet hashes $\approx 160\text{ KB}$ RAM + max $50\text{ MB}$ IndexedDB storage—zero risk of memory bloat).
  * **Tier 2 (LoRa Long-Range Backbone):** Fixed or mobile LoRa Relay Nodes (gateways) bridge local phone clusters over multi-kilometer distances to other districts and the Crisis Command Center.
* **Loop Prevention:** Every packet has a unique 8-byte `packet_id` (hash of payload + sender + timestamp) and a `ttl` (Time-To-Live, default `5`). Nodes drop any `packet_id` already present in their `seenPackets` LRU cache and decrement `ttl` on every hop.

### C. Cryptographic Identity Instead of MAC Addresses
* **Rule:** Modern iOS and Android enforce MAC Address Randomization, making MAC-based user tracking impossible and insecure.
* **Identity Model:**
  * On first offline boot, the app generates an asymmetric keypair (`Ed25519` signing key + `X25519` encryption key) stored in `IndexedDB`.
  * `User_ID` = Base58/Hex short fingerprint of the Public Key (e.g., `AEG-7F9A-3C12`).
  * **Adding Friends:** Users display their Public Key as a QR code (or copyable invite string) and scan each other's screens offline.
  * **Security:**
    * Private messages are encrypted End-to-End (`NaCl box`). Relay nodes and LoRa gateways route the ciphertext blindly without being able to read it.
    * Global Alerts from the Crisis Command Center are signed with the Command Center's Master Private Key. Citizen apps verify the signature against a hardcoded Master Public Key—preventing spoofed panic alerts.

---

## 3. BINARY PACKET SPECIFICATION (`OMNI-BIN-v1`)

Implement a TypeScript encoder/decoder (`src/protocol/packetCodec.ts`) that packs/unpacks messages into `Uint8Array` binary frames:

```text
Offset | Size (Bytes) | Field          | Description
-------|--------------|----------------|--------------------------------------------------
0      | 1            | Version & Type | Bits 0-3: Version (0x1), Bits 4-7: MsgType
       |              |                | (0x1=GLOBAL_ALERT, 0x2=HAZARD_REPORT,
       |              |                |  0x3=RESOURCE_UPDATE, 0x4=P2P_DM, 0x5=ACK)
1      | 1            | Priority & TTL | Bits 0-1: Priority (0-3), Bits 2-7: TTL (0-63)
2      | 8            | Packet_ID      | Unique 64-bit truncated SHA-256 hash (dedup)
10     | 6            | Sender_ID      | 48-bit Public Key fingerprint
16     | 6            | Target_ID      | 48-bit Target fingerprint (0xFFFFFFFFFFFF = Broadcast)
22     | 4            | Timestamp      | Unix timestamp (seconds, uint32)
26     | 4            | Latitude       | Fixed-point int32 (lat * 1e6)
30     | 4            | Longitude      | Fixed-point int32 (lon * 1e6)
34     | 1            | Subtype/Code   | Hazard/Resource enum code (e.g., 0x01=Flood, 0x02=Fire)
35     | 1            | Payload_Len    | Length of encrypted/compressed payload (0-180 bytes)
36     | N            | Payload        | Compressed text (Unishox2/zlib) or NaCl ciphertext
36+N   | 16 / 64      | Auth_Tag / Sig | 16B Poly1305 MAC (for DMs) or 64B Ed25519 Sig (Alerts)

```

---

## 4. APPLICATION FEATURES & USER FLOWS TO IMPLEMENT

Build a top navigation bar with a **Demo Mode Switcher** allowing the presenter to toggle effortlessly between:

1. **`[CITIZEN VIEW]`** (Mobile-first high-contrast crisis app)
2. **`[COMMAND CENTER VIEW]`** (Dispatcher dashboard)
3. **`[LIVE MESH TOPOLOGY VIEW]`** (Interactive network visualizer for the jury)

### View 1: Citizen App (`CitizenView.tsx`)

1. **Home / Quick Action Hub (Max 2 clicks to critical actions):**
* Big high-contrast buttons: **"ZGŁOŚ ZAGROŻENIE" (Report Hazard)**, **"MAPA ZASOBÓW" (Resource Map)**, **"WIADOMOŚCI P2P" (Trusted Contacts)**.
* Status bar showing: Offline Mode Active, Mesh Connection Type (`BLE P2P` / `LoRa Bridge`), Battery Saver Mode, and Airtime Budget.


2. **Offline Tactical Map (`CrisisMap.tsx`):**
* Displays current user GPS (or simulated Warsaw coordinates).
* Color-coded pins:
* **Blue/Green:** Safe Shelters, Drinking Water Points, Power Charging Stations, Medical Points (with live capacity/supply status).
* **Red/Orange Polygons & Pins:** Verified Danger Zones (flooded streets, downed power lines, chemical hazards).


* Clicking **"Zgłoś zagrożenie"** drops a pin at user's location, lets them pick category (Zalanie / Pożar / Brak prądu / Ranni / Blokada drogi) + short note, encodes it into an `OMNI-BIN-v1` packet (`PRIO_1`), and injects it into the mesh.


3. **Encrypted Friends List & P2P Chat (`ContactsChat.tsx`):**
* Displays user's `AEG-XXXX` ID and QR Code.
* "Add Trusted Contact" modal (paste friend's ID/PubKey or scan QR; include a 1-click "Load Demo Contact" button for fast hackathon presentation).
* End-to-End Encrypted chat showing delivery status badges: `Queued Locally (Store & Forward)` $\rightarrow$ `Hopping via Mesh (TTL: 4)` $\rightarrow$ `Delivered (ACK)`.


4. **Global Alert Banner:**
* When a signed `GLOBAL_ALERT` (`PRIO_0`) arrives from the Command Center, triggers a high-contrast full-width banner with vibration/audio alert and automatically plots the danger zone on the map.



### View 2: Crisis Command Center (`CommandCenterView.tsx`)

1. **Incoming Reports & Deduplication / Fake-Alarm Filter Engine:**
* Aggregates incoming `HAZARD_REPORT` packets from the LoRa backbone.
* **Smart Clustering & Verification Algorithm:** Automatically groups reports of the same hazard type within a `250m` radius and `30-minute` window.
* `1 report` = Status: `UNVERIFIED (Low Confidence)`
* `2+ reports from unique Sender_IDs` = Status: `CORROBORATED`
* `3+ reports` = Auto-promoted to `VERIFIED INCIDENT` (filters out single-source noise/panic).


* Dispatcher can click **"Zatwierdź i rozgłoś (Broadcast)"** or **"Odrzuć (Fałszywy alarm)"**.


2. **Global Alert Broadcaster:**
* Form to issue an official signed `PRIO_0` emergency alert (e.g., *"EWAKUACJA: Zalanie ul. Czerniakowskiej. Kieruj się do punktu wody: Szkoła Podstawowa nr 12"*), optionally attaching coordinates that immediately appear as a Red Danger Zone on all citizen maps.


3. **Resource Management:**
* Toggle status of municipal resources (e.g., mark a water point as `DEPLETED` or generator as `ACTIVE`)—broadcasts compact `PRIO_2` binary updates across the mesh.



### View 3: Live Mesh Topology & Resilience Visualizer (`MeshVisualizer.tsx`)

* **Crucial for winning Jury points (30% Innovation + 20% Resilience Engineering):**
* Interactive node-link graph (using HTML5 Canvas / SVG / React Flow) showing:
* **Citizen Phones** (moving or clustered in districts)
* **LoRa Relay Gateways** (long-range links)
* **Command Center Node**


* **Live Animated Packet Hops:** When a user sends a message or hazard report in View 1, animate the binary packet jumping node-by-node (showing `TTL` decrementing and `packet_id` deduplication).
* **Chaos Engineering / Node Kill Switch:** Allow clicking any LoRa Gateway node on the graph to **"KILL NODE (Simulate Power Outage/Destruction)"**. Show the jury how packets automatically reroute around the dead node via P2P phone-to-phone Store-and-Forward bridges!
* **Payload Efficiency Inspector:** Side-by-side comparison widget showing raw JSON size (e.g., `340 bytes`) vs. `OMNI-BIN-v1` binary frame size (`44 bytes` — **87% bandwidth reduction**) and live LoRa 868 MHz Duty Cycle airtime calculation.

---

## 5. DIRECTORY STRUCTURE & EXECUTION PLAN

Generate the project cleanly in a single monorepo structure:

```text
aegis-mesh/
├── package.json                 # Concurrent scripts to run server + client
├── server/
│   ├── index.ts                 # WebSocket Mesh Router, Topology State & Serial LoRa Bridge
│   └── meshSimulator.ts         # Proximity routing, TTL handling, node failure simulation
├── src/
│   ├── protocol/
│   │   ├── packetCodec.ts       # Binary Uint8Array encoder/decoder (OMNI-BIN-v1)
│   │   ├── crypto.ts            # TweetNaCl keygen, E2EE box, Ed25519 alert signing
│   │   └── deduplicator.ts      # Spatial-temporal clustering for Command Center reports
│   ├── db/
│   │   └── offlineStore.ts      # Dexie.js IndexedDB schema (messages, contacts, reports, queue)
│   ├── network/
│   │   └── meshClient.ts        # Offline queue manager + WebSocket/WebSerial transport
│   ├── components/
│   │   ├── CitizenView.tsx      # Mobile-first citizen UI
│   │   ├── CrisisMap.tsx        # MapLibre offline tactical map
│   │   ├── ContactsChat.tsx     # QR identity + E2EE P2P chat
│   │   ├── CommandCenterView.tsx# Dispatcher triage, clustering & global alert signer
│   │   └── MeshVisualizer.tsx   # Interactive topology graph + Node Kill Switch + Byte inspector
│   ├── App.tsx                  # Role switcher + live network stats header
│   └── main.tsx                 # PWA Service Worker registration
└── README.md                    # Comprehensive technical documentation (required by BHL rules)

```

### Step-by-Step Build Order for the Coding Agent:

1. **Initialize Project:** Scaffold Vite + React + TypeScript + Tailwind + Express/WS server in one repo. Configure `vite-plugin-pwa` for full offline asset caching.
2. **Core Protocol & Crypto (`src/protocol/`):** Implement `packetCodec.ts` (strict `DataView` / `Uint8Array` binary packing), `crypto.ts` (NaCl keys + signatures), and `deduplicator.ts` (Haversine distance clustering).
3. **Offline Storage (`src/db/offlineStore.ts`):** Set up `Dexie.js` tables (`messages`, `reports`, `resources`, `contacts`, `outboundQueue`) with pre-seeded Warsaw crisis map data (water points, shelters, generators) so the map is immediately rich on first boot without internet.
4. **Mesh Router Backend (`server/`):** Implement WebSocket hub that maintains virtual coordinates of connected clients + 4 pre-configured LoRa Relay Gateways across Warsaw districts, enforces `TTL` and `seenPackets` deduplication, simulates multi-hop latency, and supports toggling gateway nodes online/offline.
5. **UI Views (`src/components/`):** Build `CitizenView`, `CommandCenterView`, and `MeshVisualizer` with high-contrast emergency styling (black/slate backgrounds, amber/red/cyan high-visibility accents, crisp typography).
6. **Documentation (`README.md`):** Auto-generate complete architecture docs explaining the binary protocol, duty-cycle math, cryptographic identity model, and offline resilience mechanisms (mandatory deliverable for BHL evaluation).

```

### Kilka wskazówek przed uruchomieniem agenta:
1. **Zacznij od jednego promptu inicjalizującego:** Wklej powyższy blok kodu jako główną instrukcję (`PROMPT`), a następnie poproś agenta, aby najpierw utworzył strukturę plików i warstwę protokołu + bazę offline (`Kroki 1–3`), a w drugim kroku komponenty UI i symulator sieci (`Kroki 4–6`). Dzięki temu unikniesz sytuacji, w której model ucina kod w połowie dużego pliku.
2. **Prezentacja finałowa (5 minut):** Najmocniejszym punktem Waszego demo będzie otwarcie obok siebie dwóch okien przeglądarki (lub telefonu i laptopa):
   * W jednym oknie **Widok Obywatela** (wysyłacie zgłoszenie zagrożenia oraz szyfrowaną wiadomość P2P do znajomego).
   * W drugim oknie **Wizualizator Mesh + Panel Centrali** — klikacie na jeden z przekaźników LoRa, żeby go **„wyłączyć” (symulacja awarii zasilania)**, i pokazujecie jury na żywo, jak pakiety omijają martwy węzeł przez telefony P2P, trafiają do Centrali, system odsiewa duplikaty, a Centrala podpisuje **Alert Globalny**, który natychmiast zapala czerwoną strefę na mapie obywatela (nawet po odłączeniu Wi-Fi/internetu dzięki Service Workerowi).

```