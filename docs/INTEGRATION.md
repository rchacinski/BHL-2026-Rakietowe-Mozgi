> **Dokument historyczny (sprzed scalenia).** Część ustaleń zmieniła się przy merge'u: ID Sztabu to `CC-WAW`, podpis obejmuje całą ramkę (nie sam tekst), autodetekcja modułów i zapasowy codec zostały usunięte. Aktualny stan: [`README.md`](../README.md) i [`MERGE_NOTES.md`](../MERGE_NOTES.md).

# AGENT 4 — Sztab Kryzysowy, Wizualizator Mesh, App Shell

> **Inni agenci:** najpierw przeczytajcie [HANDOFF_AGENT4.md](HANDOFF_AGENT4.md). Są tam wymagane nazwy eksportów, ustalenia dotyczące bajtów i podpisów oraz pułapki przy scalaniu.

Uruchomienie (działa samodzielnie, bez backendu i bez internetu):

```
npm install
npm run dev        # http://localhost:5173  (#split, #command, #mesh, #citizen)
```

Skróty: `1` obywatel · `2` sztab · `3` symulator mesh · `S` split-screen dla jury.

## Co jest zrobione

| Plik | Zawartość |
|---|---|
| `src/App.tsx` | Przełącznik ról, tryb Split-Screen, status (internet, backend mesh, duty cycle, moduły) |
| `src/components/command/CommandCenterView.tsx` | Panel dyspozytora: KPI, triage, mapa sytuacyjna, alert P0, zasoby P2 |
| `src/components/command/triageEngine.ts` | Klastrowanie: ten sam `HazardCode`, ≤250 m, ≤30 min; pewność wg **unikalnych** `senderId` (1/2/3+) |
| `src/components/command/commandStore.ts` | Decyzje dyspozytora, alerty (podpis Ed25519), zasoby (localStorage) |
| `src/components/command/demoReports.ts` | „Fala zgłoszeń” do demo (potwierdzone / prawdopodobne / spam z 1 klucza) |
| `src/components/visualizer/MeshVisualizer.tsx` | Graf sieci, animacja hopów (TTL, priorytet), Kill Switch, trasa do Sztabu, duty cycle, inspektor bajtów, log |
| `src/components/visualizer/meshBus.ts` | Wspólna szyna danych UI + **lokalny symulator** (flooding, TTL, cache `packet_id`, kolejki QoS P0–P3, airtime ETSI, Store & Forward) + klient WS do serwera Agenta 2 |
| `src/components/visualizer/loraAirtime.ts` | Wzór Semtech na time-on-air (SF7–SF12) i budżet 36 000 ms/h |
| `src/components/visualizer/frameCodec.ts` | **Zapasowy** codec OMNI-BIN-v1 (dokładnie wg SPEC §3) — używany tylko, gdy brak codeca Agenta 1 |
| `src/components/shell/integrations.ts` | Jedyne miejsce styku z modułami Agentów 1–3 (auto-wykrywanie przez `import.meta.glob`) |
| `src/components/shell/CitizenStub.tsx` | Tymczasowy widok obywatela — znika automatycznie po wgraniu `CitizenView.tsx` Agenta 3 |
| `src/shared/contracts.ts` | Kontrakt zespołu (bez zmian, 1:1 z `workload_distribution.md`) |

## Jak to się spina z resztą zespołu (bez merge-conflictów)

`shell/integrations.ts` wykrywa pliki innych agentów; jeśli ich nie ma — używa fallbacku. **Nie trzeba nic zmieniać w kodzie Agenta 4 po merge'u**, o ile eksporty mają te nazwy:

- **Agent 1** `src/protocol/packetCodec.ts`: `encodePacket(packet, signatureOrMac?) → Uint8Array`, `decodePacket(Uint8Array) → DecodedPacket`
- **Agent 1** `src/protocol/crypto.ts`: `signGlobalAlert(text) → Uint8Array | base64 | hex`, `verifyGlobalAlert(text, sig) → boolean`, opcjonalnie `COMMAND_CENTER_PUBLIC_KEY`
- **Agent 3** `src/components/citizen/CitizenView.tsx`: `export default` albo `export function CitizenView`

Status wykrycia widać w nagłówku (chip „moduły” → tooltip).

### Agent 2 — protokół WebSocket (`ws://<host>:8080`)

Przy starcie aplikacja próbuje połączyć się z `ws://<host>:8080` (1,5 s). Brak serwera → symulator lokalny. Wymuszenie: `?mesh=local` lub `?mesh=ws://192.168.1.10:8080`.

Klient (Sztab) **wysyła**:
- `{"type":"REGISTER_NODE","nodeId":"CC-WAW-01","role":"COMMAND_CENTER","node":{…MeshNode}}`
- `{"type":"TOPOLOGY_SNAPSHOT"}` — prośba o stan sieci
- `{"type":"TOGGLE_NODE_STATUS","nodeId":"GW-MOK","online":false}` — Kill Switch
- `{"type":"INJECT_FROM","nodeId":"<origin>","packetId":"…"}` a zaraz po nim **ramka binarna** OMNI-BIN-v1
- opcjonalnie: `MOVE_NODE {nodeId,lat,lon}`, `SET_SPREADING_FACTOR {sf}`, `RESET_AIRTIME`

Klient **oczekuje** (format tolerancyjny — pole `payload`/`data` też działa):
- `{"type":"TOPOLOGY_SNAPSHOT","nodes":[MeshNode…]}` — przy każdej zmianie (online/airtime)
- `{"type":"PACKET_HOP", …PacketHopEvent, "msgType":2}` — każdy hop (z opóźnieniem 250 ms)
- ramki binarne = pakiety dostarczone do węzła Sztabu (`CC-WAW-01`)
- opcjonalnie `{"type":"LOG","level":"warn","text":"…"}`

Topologia demo (`visualizer/demoTopology.ts`) = 5 bram (SRD, PRA, MOK, WOL, URS) + Sztab + 11 telefonów. Reguły łączy jak u Agenta 2: BLE ≤1,5 km, telefon↔brama ≤3 km, brama↔brama/Sztab ≤8 km. Wyłączenie **GW-MOK** zmusza ruch z Mokotowa do korytarza BLE wzdłuż Puławskiej — główny moment demo.

### Formaty payloadu (propozycja do potwierdzenia z Agentem 3)

- `GLOBAL_ALERT` (P0): `subtype` = `HazardCode`, `lat/lon` = środek strefy, payload = tekst (≤180 B UTF-8), podpis Ed25519 (64 B) z tekstu.
- `RESOURCE_UPDATE` (P2): `subtype` = `ResourceCode`, `lat/lon` = pozycja zasobu, payload = `"<ID>:<ACTIVE|LOW|DEPLETED>"` np. `W1:DEPLETED`. ID zasobów jak w `command/resources.ts` (W1–W3, G1–G2, S1–S2, M1) — Agent 1 powinien użyć tych samych ID w `seedInitialWarsawData()`.

## Scenariusz demo (5 min)

1. `S` → split-screen. Po lewej telefon obywatela, po prawej sieć mesh.
2. Kliknij **GW-MOK** na mapie (awaria). „Zgłoszenie z mojego telefonu” → pakiet idzie telefonami BLE do GW-SRD → Sztab (biała trasa).
3. Zakładka **SZTAB** → „Fala zgłoszeń (demo)” → 10 zgłoszeń zamienia się w 5 incydentów; zalanie = POTWIERDZONE, spam z jednego klucza zostaje NIEZWERYFIKOWANY.
4. „Zatwierdź i wyślij na mapy” → podpisany alert P0, zasięg X/Y węzłów, telefon obywatela pokazuje czerwony baner ✓.
5. „Test QoS” → zalanie sieci P3, alert P0 wyprzedza kolejki; inspektor bajtów: JSON vs OMNI-BIN-v1 (ok. −75% dla krótkiego zgłoszenia, ok. −55% dla podpisanego alertu z długim tekstem) i airtime.
