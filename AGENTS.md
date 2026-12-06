# PROJECT SPECIFICATION: OmniNode (CYFROWA TARCZA)

**Context:** Best Hacking League (BHL) 2026 - Software Track ("Cyfrowa Tarcza: Systemy Odporne na Kryzys")
**Objective:** Build a working, offline-first, resilient crisis communication & resource coordination system combining Hybrid P2P/LoRa Mesh networking, cryptographic identity, citizen emergency reporting, offline mapping, and a Crisis Command Center dashboard.

---

## 1. RECOMMENDED TECH STACK (OPTIMIZED FOR 15-HOUR HACKATHON DELIVERY)

Do NOT build native Android/iOS binaries (Gradle/Xcode build times and BLE background restrictions will kill hackathon velocity). Use a **Progressive Web App (PWA) + Node.js/WebSocket Mesh Simulator & Hardware Bridge** architecture. It runs instantly on any laptop and smartphone browser and bridges to real ESP32 LoRa hardware via USB serial (on the server) if available.

**What "offline" means in this project:** the system never needs the **internet**. The PWA shell, map tiles, fonts and data are cached locally (Service Worker + IndexedDB), and the app keeps working (reading the map, composing reports, queueing messages) with no connection at all. Packet transport between devices is provided by the local Mesh Router running on a laptop in the same LAN / hotspot, which **simulates** the radio layer (BLE/Wi-Fi Direct/LoRa). State this honestly in the README.

### Frontend (Citizen App + Crisis Command Center in one unified codebase with Role Switcher)
* **Framework:** React 18 + TypeScript + Vite (`vite-plugin-pwa` for full offline caching & Service Worker).
* **Secure context (MANDATORY):** Service Workers, camera access (QR scanning) and WebCrypto only work over **HTTPS or `localhost`**. A phone opening `http://192.168.x.x:5173` gets none of them. Therefore:
  * Use `@vitejs/plugin-basic-ssl` (or `mkcert` certificates) and `server.host: true` in `vite.config.ts`, so phones open `https://<laptop-ip>:5173`.
  * An HTTPS page cannot open a plain `ws://` socket (mixed content). Proxy the mesh WebSocket through the Vite dev server (`server.proxy['/mesh'] = { target: 'ws://localhost:8080', ws: true }`) so the client connects same-origin to `wss://<host>/mesh`.
  * Do not depend on `crypto.subtle`; use `nacl.hash` (SHA-512) from `tweetnacl` for all hashing.
* **Styling & UI:** Tailwind CSS + Lucide React icons. **Mandatory High-Contrast Dark Mode** (OLED battery-saving, high visibility in crisis/smoke conditions, large touch targets ≥ 48 px).
* **Offline Mapping:** `MapLibre GL JS` + `pmtiles` (Warsaw extract prepared before the event with `pmtiles extract`), with a pre-cached GeoJSON fallback. **All map assets must be local:** the `.pmtiles` file, the style JSON, **glyphs (font PBFs)** and **sprites**. If glyphs/sprites point to a remote URL, labels and icons will not render offline. Include interactive markers for Water Points, Power Generators, Shelters, Medical Aid, and Hazard Zones.
* **Local Offline Database:** `Dexie.js` (IndexedDB wrapper) for persistent local storage of messages, contacts, map pins, and outgoing packet queues (Store-and-Forward / Delay-Tolerant Networking).
* **Cryptography:** `tweetnacl` + `tweetnacl-util` (Ed25519 for digital signatures of Command Center global alerts, X25519 + XSalsa20-Poly1305 for End-to-End Encrypted P2P messaging, `nacl.hash` for packet IDs and fingerprints).
* **QR Code Identity Exchange:** `qrcode.react` & `html5-qrcode` (for scanning a friend's public keys QR code offline to add them without MAC addresses; requires the secure context above).

### Backend / Mesh Network Simulation & LoRa Hardware Bridge
* **Runtime:** Node.js + TypeScript (run with `tsx`) + **`ws`** (plain WebSockets, binary `Uint8Array` frames). Do NOT use Socket.io or Express — they are not needed.
* **Purpose:** Acts as the **Virtual Ether & LoRa Mesh Router** during live demo (simulating multi-hop routing, packet TTL, node failures, duty-cycle packet prioritization, and P2P proximity transfers between phones and LoRa gateways) AND bridges to physical ESP32 LoRa nodes via `serialport` if connected via USB.
* **Hardware bridge note:** the Web Serial API works only in desktop Chromium browsers (Chrome/Edge), never on phones. The primary path for real hardware is therefore `serialport` on the Node server; Web Serial in the browser is an optional extra for desktop only.
* **Optional Firmware (if physical ESP32 + SX1262/SX1276 boards are present):** C++ (PlatformIO / Arduino) using `RadioLib` implementing raw LoRa physical layer (no LoRaWAN overhead) with binary packet framing identical to `OMNI-BIN-v1` (big-endian, see Section 3).

---

## 2. CRITICAL ARCHITECTURAL & PROTOCOL RULES (MUST FOLLOW STRICTLY)

Coding agents MUST adhere to these engineering constraints—do not deviate or use naive cloud-first patterns:

### A. Replacing LoRaWAN & Working Within the Duty Cycle
* **Rule:** Do NOT implement LoRaWAN (Class A/B/C, JoinEUI, AppKey, or cloud gateways). LoRaWAN requires centralized network servers and imposes heavy header overhead.
* **Protocol Design (`OMNI-BIN-v1`):** Implement a custom, connectionless **Flooding Mesh with Managed Routing & QoS** directly over raw LoRa physical layer + Smartphone BLE/Wi-Fi Direct (simulated via proximity rooms in the Mesh Router).
* **Duty Cycle (EU 868 MHz, ETSI EN 300 220 / ERC Rec. 70-03):**
  * Sub-band **868.0–868.6 MHz**: 1% duty cycle → **36 s of airtime per hour** per transmitter. Default channel for all traffic.
  * Sub-band **869.4–869.65 MHz**: 10% duty cycle → **360 s per hour** (up to 500 mW ERP). Reserve it for `PRIO_0` Command Center alerts — a strong argument for the jury.
* **Duty Cycle Mitigation:**
  1. **Ultra-Compact Binary Framing:** Never transmit JSON over the radio layer. Serialize all packets into compact byte buffers before transmission and deserialize only at the client edge. Hard limit: **a frame is at most 255 bytes** (SX126x/SX127x maximum LoRa payload). Typical sizes: hazard report ≈ 40–60 B, ACK = 44 B, signed alert ≈ 100–250 B (see Section 3 for per-type limits).
  2. **Strict QoS Priority Queue:** Every node maintains 4 priority queues. Higher priority packets ALWAYS preempt lower priority packets when radio airtime is available:
     * `PRIO_0 (CRITICAL)`: Crisis Command Center Global Alerts & Evacuation Orders.
     * `PRIO_1 (HIGH)`: Citizen SOS & Hazard Reports (flooded roads, downed power lines, fires).
     * `PRIO_2 (MEDIUM)`: Resource Status Updates (water/generator depletion).
     * `PRIO_3 (LOW)`: Private P2P encrypted messages between friends and ACKs.
  3. **Airtime Budget Tracker:** Track simulated/real airtime per node in milliseconds (out of 36,000 ms/hour for the 1% sub-band, sliding 1-hour window) and display a live **"Duty Cycle Airtime Budget"** gauge in the UI. Compute airtime with the Semtech formula (AN1200.13, implemented in `src/protocol/airtime.ts`):
     ```text
     T_sym      = 2^SF / BW
     T_preamble = (n_preamble + 4.25) * T_sym
     n_payload  = 8 + max( ceil( (8*PL - 4*SF + 28 + 16*CRC - 20*IH) / (4*(SF - 2*DE)) ) * (CR + 4), 0 )
     T_packet   = T_preamble + n_payload * T_sym
     ```
     Defaults: `SF=9, BW=125 kHz, CR=1 (4/5), n_preamble=8, CRC=1, IH=0 (explicit header), DE=0` (`DE=1` for SF11/SF12 at 125 kHz). Reference values: a 50 B frame ≈ **0.33 s at SF9** (≈ 100 frames/hour in 36 s) and ≈ **2.3 s at SF12** (≈ 15 frames/hour). Show the selected SF in the UI.

### B. Hybrid Phone-to-Phone (P2P) + LoRa Gateway Architecture
* **Rule:** Smartphones do not have LoRa transceivers. The system operates in two seamless tiers:
  * **Tier 1 (Phone ↔ Phone Delay-Tolerant Mesh):** Phones exchange encrypted packets directly over short-range P2P (BLE/Wi-Fi Direct abstraction) using Store-and-Forward. Memory footprint per device is capped: LRU cache of the last 5,000 packet IDs (5,000 × 8 B = 40 KB of raw data, < 200 KB including JS `Map` overhead) + max 50 MB IndexedDB storage — zero risk of memory bloat.
  * **Tier 2 (LoRa Long-Range Backbone):** Fixed or mobile LoRa Relay Nodes (gateways) bridge local phone clusters over multi-kilometer distances to other districts and the Crisis Command Center.
* **Loop Prevention:** Every packet has a unique 8-byte `packet_id` and a `ttl` (Time-To-Live, default `5`). Nodes drop any `packet_id` already present in their `seenPackets` LRU cache and decrement `ttl` on every hop (drop when it reaches 0). The `packet_id` MUST NOT depend on the TTL byte (see Section 3), otherwise every hop would produce a "new" packet.

### C. Cryptographic Identity Instead of MAC Addresses
* **Rule:** Modern iOS and Android enforce MAC Address Randomization, making MAC-based user tracking impossible and insecure.
* **Identity Model:**
  * On first boot, the app generates two keypairs offline — `Ed25519` (signing, `nacl.sign.keyPair()`) and `X25519` (encryption, `nacl.box.keyPair()`) — and stores them in `IndexedDB`.
  * `Sender_ID` (48 bits) = first 6 bytes of `nacl.hash(Ed25519 public key)`.
  * `User_ID` = the same 6 bytes as 12 uppercase hex characters, displayed as `AEG-XXXX-XXXX-XXXX` (e.g., `AEG-7F9A-3C12-B4E0`).
  * **Adding Friends:** The QR code / invite string contains **both full public keys** (32 B Ed25519 + 32 B X25519, Base64) plus a display name. A 6-byte ID alone is NOT enough to encrypt or verify anything.
  * **Security:**
    * Private messages are encrypted End-to-End (`NaCl box`). Relay nodes and LoRa gateways route the ciphertext blindly without being able to read it.
    * A frame carries only the 6-byte `Sender_ID`, not the sender's full X25519 key. The recipient looks up the sender's X25519 public key in its contacts by `Sender_ID`. **A DM can only be decrypted if the sender is already a trusted contact** (added via QR/invite). DMs from unknown senders are shown as "encrypted message from unknown sender – add contact to read".
    * Global Alerts from the Crisis Command Center are signed with the Command Center's Master Ed25519 Private Key. Citizen apps verify the signature against a hardcoded Master Public Key — preventing spoofed panic alerts.

---

## 3. BINARY PACKET SPECIFICATION (`OMNI-BIN-v1`)

Implement a TypeScript encoder/decoder (`src/protocol/packetCodec.ts`) that packs/unpacks messages into `Uint8Array` binary frames.

**Encoding conventions:**
* All multi-byte integers are **big-endian** (network byte order; `DataView` default — always pass `littleEndian = false` explicitly).
* Bit numbering: **bit 0 = least significant bit (LSB)**.
* Maximum total frame size: **255 bytes**. The encoder MUST reject larger frames.

### Common header (36 bytes)

```text
Offset | Size (B) | Field          | Description
-------|----------|----------------|------------------------------------------------------------
0      | 1        | Version & Type | Bits 0-3: Version (0x1); Bits 4-7: MsgType
       |          |                | byte0 = (MsgType << 4) | Version
       |          |                | MsgType: 0x1=GLOBAL_ALERT, 0x2=HAZARD_REPORT,
       |          |                |          0x3=RESOURCE_UPDATE, 0x4=P2P_DM, 0x5=ACK
1      | 1        | Priority & TTL | Bits 0-1: Priority (0-3); Bits 2-7: TTL (0-63)
       |          |                | byte1 = (TTL << 2) | Priority
       |          |                | The ONLY field relays modify (TTL decrement).
2      | 8        | Packet_ID      | First 8 bytes of nacl.hash() — see "Packet_ID" below
10     | 6        | Sender_ID      | 48-bit fingerprint of sender's Ed25519 public key
16     | 6        | Target_ID      | 48-bit target fingerprint (0xFFFFFFFFFFFF = Broadcast)
22     | 4        | Timestamp      | Unix time in seconds, uint32
26     | 4        | Latitude       | int32, lat * 1e6
30     | 4        | Longitude      | int32, lon * 1e6
34     | 1        | Subtype/Code   | Hazard/Resource enum (e.g., 0x01=Flood, 0x02=Fire)
35     | 1        | Payload_Len    | Length N of the Payload field in bytes (per-type limits below)
36     | N        | Payload        | Type-specific, see below
36+N   | 0 / 64   | Signature      | 64 B Ed25519 signature (GLOBAL_ALERT only), otherwise absent
```

### Per-type payload layout and limits

```text
MsgType          | Payload layout                                   | Max N | Trailer | Max frame
-----------------|--------------------------------------------------|-------|---------|----------
GLOBAL_ALERT     | Compressed alert text                            | 150   | 64 B sig| 250 B
HAZARD_REPORT    | Compressed short note (may be empty)             | 64    | none    | 100 B
RESOURCE_UPDATE  | 1 B status + 2 B resource id + optional note     | 32    | none    | 68 B
P2P_DM           | 24 B nonce || nacl.box output (plaintext + 16 B  | 210   | none    | 246 B
                 | Poly1305 MAC, prepended by tweetnacl)            |       |         |
                 | → max plaintext = 210 - 24 - 16 = 170 B          |       |         |
ACK              | 8 B Packet_ID of the acknowledged packet         | 8     | none    | 44 B
                 | (Target_ID = original sender)                    |       |         |
```

### Packet_ID and signature rules (TTL-independent)
* Relays decrement TTL, so byte 1 changes on every hop. **Neither `Packet_ID` nor the signature may cover the original value of byte 1.**
* `Packet_ID` = first 8 bytes of `nacl.hash(byte0 || bytes 10..(36+N-1))` — the whole frame except byte 1 (Priority/TTL), the Packet_ID field itself, and the signature.
* `Signature` (GLOBAL_ALERT) = `nacl.sign.detached(m, masterSecretKey)`, where `m` = bytes `0..(36+N-1)` with **byte 1 set to `0x00`**. Verifiers apply the same masking before `nacl.sign.detached.verify`. Priority is fixed to `PRIO_0` for alerts, so masking it is safe.
* Relays MUST NOT modify any byte other than byte 1.

### Payload compression
* Use **Unishox2** (designed for short strings) or a static dictionary of common Polish crisis phrases, with a 1-bit flag / fallback to raw UTF-8 when compression does not reduce size.
* Do NOT use zlib/deflate: on short texts (< 100 B) its headers usually make the output **larger** than the input.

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
   * Clicking **"Zgłoś zagrożenie"** drops a pin at the user's location, lets them pick a category (Zalanie / Pożar / Brak prądu / Ranni / Blokada drogi) + short note (max 64 B after compression), encodes it into an `OMNI-BIN-v1` `HAZARD_REPORT` packet (`PRIO_1`), and injects it into the mesh.

3. **Encrypted Friends List & P2P Chat (`ContactsChat.tsx`):**
   * Displays the user's `AEG-XXXX-XXXX-XXXX` ID and QR Code (containing both public keys).
   * "Add Trusted Contact" modal (paste friend's invite string or scan QR; include a 1-click "Load Demo Contact" button for fast hackathon presentation).
   * End-to-End Encrypted chat (max 170 B plaintext per message) showing delivery status badges: `Queued Locally (Store & Forward)` → `Hopping via Mesh (TTL: 4)` → `Delivered (ACK)`.

4. **Global Alert Banner:**
   * When a `GLOBAL_ALERT` (`PRIO_0`) with a valid Master signature arrives, trigger a high-contrast full-width banner with vibration/audio alert and automatically plot the danger zone on the map. Alerts with an invalid signature are dropped and logged as "spoofed alert rejected".

### View 2: Crisis Command Center (`CommandCenterView.tsx`)

1. **Incoming Reports & Deduplication / Fake-Alarm Filter Engine:**
   * Aggregates incoming `HAZARD_REPORT` packets from the LoRa backbone.
   * **Smart Clustering & Verification Algorithm:** Automatically groups reports of the same hazard type within a `250 m` radius (Haversine) and a `30-minute` window. Count only **unique `Sender_ID`s** per cluster:
     * `1 unique sender` = Status: `UNVERIFIED (Low Confidence)`
     * `2 unique senders` = Status: `CORROBORATED`
     * `3+ unique senders` = Auto-promoted to `VERIFIED INCIDENT` (filters out single-source noise/panic).
   * **Known limitation — Sybil attack:** generating a new keypair is free, so one person can pose as several "unique" senders. Mitigations to implement (and describe in the README):
     * Auto-promotion only **flags** an incident; broadcasting an alert always requires a dispatcher decision.
     * Rate-limit reports per ingress LoRa gateway / phone cluster and show the ingress path, so 3 reports arriving through a single phone look suspicious.
     * Give extra weight to senders who are QR-verified trusted contacts of other users (web of trust), when that information is available.
   * Dispatcher can click **"Zatwierdź i rozgłoś (Broadcast)"** or **"Odrzuć (Fałszywy alarm)"**.

2. **Global Alert Broadcaster:**
   * Form to issue an official signed `PRIO_0` emergency alert (e.g., *"EWAKUACJA: Zalanie ul. Czerniakowskiej. Kieruj się do punktu wody: Szkoła Podstawowa nr 12"*), optionally attaching coordinates that immediately appear as a Red Danger Zone on all citizen maps.
   * Show a live byte counter: compressed text must fit in 150 B (the 255 B frame limit minus header and signature); block sending above the limit.

3. **Resource Management:**
   * Toggle status of municipal resources (e.g., mark a water point as `DEPLETED` or a generator as `ACTIVE`) — broadcasts compact `PRIO_2` `RESOURCE_UPDATE` packets across the mesh.

### View 3: Live Mesh Topology & Resilience Visualizer (`MeshVisualizer.tsx`)

* **Crucial for winning Jury points (30% Innovation + 20% Resilience Engineering).**
* Interactive node-link graph (using HTML5 Canvas / SVG / React Flow) showing:
  * **Citizen Phones** (moving or clustered in districts)
  * **LoRa Relay Gateways** (long-range links)
  * **Command Center Node**
* **Live Animated Packet Hops:** When a user sends a message or hazard report in View 1, animate the binary packet jumping node-by-node (showing `TTL` decrementing and `packet_id` deduplication).
* **Chaos Engineering / Node Kill Switch:** Allow clicking any LoRa Gateway node on the graph to **"KILL NODE (Simulate Power Outage/Destruction)"**. Show the jury how packets automatically reroute around the dead node via P2P phone-to-phone Store-and-Forward bridges.
* **Payload Efficiency Inspector:** Side-by-side comparison widget showing the **live-computed** size of the equivalent JSON (e.g., ≈ 340 B for a hazard report) vs. the actual `OMNI-BIN-v1` frame size (e.g., ≈ 52 B for a report with a short note, ≈ 85% reduction) and the airtime of both at the selected SF (from `airtime.ts`). Never hardcode the numbers — compute them from the real encoded packet.

---

## 5. DIRECTORY STRUCTURE & EXECUTION PLAN

Generate the project cleanly in a single monorepo structure:

```text
aegis-mesh/
├── package.json                  # Concurrent scripts to run server + client
├── vite.config.ts                # PWA plugin, basic-ssl, host: true, /mesh WebSocket proxy
├── public/
│   └── map/                      # warsaw.pmtiles, style.json, glyphs/, sprites/ (all local)
├── server/
│   ├── index.ts                  # ws Mesh Router, Topology State & serialport LoRa Bridge
│   └── meshSimulator.ts          # Proximity routing, TTL handling, node failure simulation
├── src/
│   ├── protocol/
│   │   ├── packetCodec.ts        # Binary Uint8Array encoder/decoder (OMNI-BIN-v1)
│   │   ├── airtime.ts            # Semtech LoRa airtime formula + duty-cycle budget
│   │   ├── crypto.ts             # TweetNaCl keygen, E2EE box, Ed25519 alert signing, IDs
│   │   └── deduplicator.ts       # Spatial-temporal clustering for Command Center reports
│   ├── db/
│   │   └── offlineStore.ts       # Dexie.js IndexedDB schema (messages, contacts, reports, queue)
│   ├── network/
│   │   └── meshClient.ts         # Offline queue manager + WebSocket transport (opt. Web Serial)
│   ├── components/
│   │   ├── CitizenView.tsx       # Mobile-first citizen UI
│   │   ├── CrisisMap.tsx         # MapLibre offline tactical map
│   │   ├── ContactsChat.tsx      # QR identity + E2EE P2P chat
│   │   ├── CommandCenterView.tsx # Dispatcher triage, clustering & global alert signer
│   │   └── MeshVisualizer.tsx    # Interactive topology graph + Node Kill Switch + Byte inspector
│   ├── App.tsx                   # Role switcher + live network stats header
│   └── main.tsx                  # PWA Service Worker registration
└── README.md                     # Comprehensive technical documentation (required by BHL rules)
```

### Step-by-Step Build Order for the Coding Agent:

1. **Initialize Project:** Scaffold Vite + React + TypeScript + Tailwind + a `ws` server (run with `tsx`) in one repo. Configure `vite-plugin-pwa` for full offline asset caching (including `public/map/**`), `@vitejs/plugin-basic-ssl`, `server.host: true` and the `/mesh` WebSocket proxy.
2. **Core Protocol & Crypto (`src/protocol/`):** Implement `packetCodec.ts` (strict big-endian `DataView` / `Uint8Array` packing, per-type limits, 255 B cap, TTL-independent Packet_ID), `airtime.ts`, `crypto.ts` (NaCl keys, IDs, box with nonce, masked-TTL signatures), and `deduplicator.ts` (Haversine clustering by unique senders). Add unit tests for encode → decode round-trips, signature verification after TTL decrement, and DM decryption.
3. **Offline Storage (`src/db/offlineStore.ts`):** Set up `Dexie.js` tables (`messages`, `reports`, `resources`, `contacts`, `outboundQueue`) with pre-seeded Warsaw crisis map data (water points, shelters, generators) so the map is immediately rich on first boot without internet.
4. **Mesh Router Backend (`server/`):** Implement a WebSocket hub that maintains virtual coordinates of connected clients + 4 pre-configured LoRa Relay Gateways across Warsaw districts, enforces `TTL` and `seenPackets` deduplication, simulates multi-hop latency and per-node airtime, and supports toggling gateway nodes online/offline.
5. **UI Views (`src/components/`):** Build `CitizenView`, `CommandCenterView`, and `MeshVisualizer` with high-contrast emergency styling (black/slate backgrounds, amber/red/cyan high-visibility accents, crisp typography).
6. **Documentation (`README.md`):** Write complete architecture docs explaining the binary protocol, duty-cycle and airtime math, the cryptographic identity model, offline resilience mechanisms, what is simulated vs. real, and known limitations (Sybil resistance, 48-bit ID collisions) — a mandatory deliverable for BHL evaluation.
