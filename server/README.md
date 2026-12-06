# Agent 2 — Mesh Router, LoRa Simulator & Network Transport

Owned directories: `server/`, `src/network/`. Shared types: `src/shared/contracts.ts`.

## Run

```bash
npm install
npm run server          # ws://0.0.0.0:8080 (any path, e.g. /mesh), watch mode
npm run test:network    # simulator, router protocol and real WebSocket integration
```

Environment variables: `PORT` (8080), `HOP_DELAY_MS` (650), `LORA_SF` (9),
`OMNINODE_SERIAL_PORT` (e.g. `COM5`, enables the USB LoRa bridge), `OMNINODE_SERIAL_NODE` (`GW-SRD`).

HTTP: `GET /health`, `GET /topology` (JSON snapshot, handy for debugging).

`vite.config.ts` already proxies the socket so HTTPS pages can use `wss://`:

```ts
server: { host: true, proxy: { '/mesh': { target: 'ws://localhost:8080', ws: true } } }
```

## Using the client (Agents 3 & 4)

```ts
import { getMeshClient } from './network/meshClient';

const mesh = getMeshClient({ role: 'CITIZEN_PHONE', label: 'Anna' }); // or 'COMMAND_CENTER' / 'OBSERVER'
mesh.on('frame', (bytes, { header, source }) => { /* decodePacket(bytes) from Agent 1 */ });
mesh.on('hop', (e) => {/* PacketHopEvent → animate */});
mesh.on('topology', (t) => {/* nodes + links + airtime gauges */});
mesh.on('dropped', (e) => {/* DUPLICATE / TTL_EXHAUSTED / NODE_OFFLINE / DUTY_CYCLE_EXCEEDED */});
mesh.on('stored', (e) => {/* no neighbours: held for Store-and-Forward */});
mesh.on('status', (s) => {/* IDLE | CONNECTING | ONLINE | OFFLINE */});
mesh.on('queue', (n) => {/* offline queue length → "W kolejce offline" badge */});
mesh.connect();

mesh.send(frameBytes);                       // 'SENT' | 'QUEUED' — never throws for connectivity
mesh.toggleNodeStatus('GW-MOK', false);      // Kill switch
mesh.moveNode(52.21, 21.01);                 // move my phone (or pass a nodeId)
mesh.resetSimulation();                      // before a demo run
await mesh.connectPhysicalLoRaUSB();         // from a click handler, Chrome/Edge desktop only
```

- Roles: `CITIZEN_PHONE` gets its own node (id persisted in localStorage, reused after reload),
  `COMMAND_CENTER` binds to `CC-WAW`, `OBSERVER` (visualizer) receives events only.
- Every client receives hop/drop/topology events; binary frames go only to clients bound to the
  node that received them. Frames are flooded, so **clients must filter DMs by `Target_ID`**.
- The offline queue is persisted in localStorage by default. Agent 1 can plug in Dexie through
  the `queueStorage: { load, save }` option.

## Wire protocol

Binary WebSocket message = one raw OMNI-BIN-v1 frame (validated: version, type, per-type
payload limit, exact length, ≤ 255 B). Text message = JSON control message, see
`src/network/meshProtocol.ts`:

| Direction | Messages |
|---|---|
| client → server | `REGISTER_NODE`, `TOGGLE_NODE_STATUS`, `MOVE_NODE`, `TOPOLOGY_SNAPSHOT` (request), `RESET_SIMULATION`, `INJECT_FROM` (next binary frame is injected at that node — single-laptop demo), `SET_SPREADING_FACTOR`, `RESET_AIRTIME` |
| server → client | `REGISTERED`, `TOPOLOGY_SNAPSHOT`, `PACKET_HOP` (+ `msgType`, `frameBytes`), `PACKET_DROPPED`, `PACKET_STORED`, `PACKET_DELIVERED` (+ `msgType`, `frameHex` — what each node received), `ERROR` |

## Simulation model

- Ranges: phone↔phone BLE ≤ 1.5 km, phone↔gateway/CC LoRa ≤ 3 km, gateway↔gateway/CC LoRa ≤ 4.5 km.
- Flooding: each transmission reaches all online neighbours; `seenPackets` LRU (5,000) drops
  duplicates; relays rewrite only byte 1 (TTL − 1); TTL 0 is delivered but not forwarded.
- QoS: 4 priority queues per node, one transmission per `HOP_DELAY_MS`; PRIO_0 always first.
- Duty cycle: LoRa airtime from the Semtech formula (`server/airtime.ts`, SF9: 50 B ≈ 329 ms),
  sliding 1-hour window, 36 s budget (1% sub-band) for PRIO_1–3 and 360 s (10% sub-band) for
  PRIO_0. When exhausted, the LoRa part of a transmission is skipped (BLE still goes out).
- Store-and-Forward: every node holds received packets (max 500, 15 min). On any topology
  change (kill/revive/move/new node) nodes exchange summary vectors with neighbours (epidemic
  routing) and re-send what the neighbour has not seen yet.

## Demo topology (`server/warsawTopology.ts`)

Same nodes as the browser simulator (`src/components/visualizer/demoTopology.ts`): CC-WAW, 5 gateways
(GW-SRD, GW-PRA, GW-MOK, GW-WOL, GW-URS) and 11 phones. New phones appear in Wierzbno.
Normal path from Mokotów: phone → GW-MOK → GW-SRD/GW-WOL → CC (3 hops). **Kill GW-MOK** → phone →
Dolny Mokotów → Pl. Unii (BLE corridor) → GW-SRD → CC (4 hops). Ursynów then needs 6 hops > TTL 5.

## USB LoRa line format (firmware contract)

One frame per line as hex, terminated with `\n`, 115200 baud. Lines that are not hex are treated
as firmware logs. Same format for the server bridge (`serialport`) and Web Serial in the browser.
