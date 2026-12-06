> **Dokument historyczny (sprzed scalenia).** Część ustaleń zmieniła się przy merge'u: ID Sztabu to `CC-WAW`, podpis obejmuje całą ramkę (nie sam tekst), autodetekcja modułów i zapasowy codec zostały usunięte. Aktualny stan: [`README.md`](../README.md) i [`MERGE_NOTES.md`](../MERGE_NOTES.md).

# HANDOFF — co muszą wiedzieć Agenci 1, 2 i 3 (oraz ich asystenci AI)

> Plik dla każdego, kto czyta kod Agenta 4 albo scala go z resztą projektu.
> Szczegóły protokołu WebSocket i scenariusz demo: [INTEGRATION.md](INTEGRATION.md).

## 0. Zasady, których nie łamać

- **Nie edytuj** `src/components/command/`, `src/components/visualizer/`, `src/components/shell/` ani `src/App.tsx`. Jeśli coś trzeba zmienić, zgłoś to Agentowi 4 (Kuba).
- **Nie zmieniaj** `src/shared/contracts.ts` bez zgody całego zespołu. Plik jest skopiowany 1:1 z `workload_distribution.md`.
- Kod Agenta 4 łączy się z Waszymi modułami **tylko** przez `src/components/shell/integrations.ts`. Nie importujcie nic z moich katalogów w swoim kodzie. Jedyny wyjątek to `meshBus` (punkt 3).

## 1. Agent 1 — codec, crypto, baza

`integrations.ts` sam wykrywa Wasze pliki (`import.meta.glob`). Gdy ich nie ma, działa mój fallback (`visualizer/frameCodec.ts`). Żeby wykrycie zadziałało, **nazwy i sygnatury muszą być dokładnie takie**:

```ts
// src/protocol/packetCodec.ts
export function encodePacket(packet: Omit<DecodedPacket, 'rawByteLength'>, signatureOrMac?: Uint8Array): Uint8Array;
export function decodePacket(buffer: Uint8Array): DecodedPacket;

// src/protocol/crypto.ts
export function signGlobalAlert(text: string): Uint8Array;            // akceptuję też base64 albo hex
export function verifyGlobalAlert(text: string, sig: Uint8Array): boolean;
export const COMMAND_CENTER_PUBLIC_KEY: Uint8Array | string;          // opcjonalnie, pokazuję w UI
```

Ustalenia, które przyjąłem. **Jeśli robicie inaczej, dajcie znać, bo inaczej coś się rozjedzie:**

| Kwestia | Moje założenie | Co się zepsuje przy niezgodności |
|---|---|---|
| Co jest podpisywane | **sam `payloadText`** (UTF-8), podpis Ed25519 = 64 B | Baner obywatela pokaże „NIEZWERYFIKOWANY” |
| Długość Auth/Sig wg typu | `GLOBAL_ALERT` = 64, `RESOURCE_UPDATE` = 64 (też podpisuje Sztab), `P2P_DM` = 16, `HAZARD_REPORT` / `ACK` = **0** | Przy ramkach z serwera Agenta 2 wycinam podpis jako ostatnie N bajtów. Inne N = zły podpis |
| `packetId` | 16 znaków hex (8 B) | Animacja tras i deduplikacja w wizualizatorze |
| `senderId` w 6 B | `AEG-XXXX-XXXX` to tylko 4 B, więc dopełniam zerami. ID bez prefiksu `AEG-` (np. `CC-WAW-01`) zamieniam na hash | **Triage liczy UNIKALNE `senderId`**. Jeśli `decodePacket` nie odtworzy ID 1:1, klastrowanie źle policzy pewność |
| Bit-layout bajtów 0–1 | bajt 0 = `(type<<4) \| version`, bajt 1 = `(ttl<<2) \| priority` | Ramki zakodowane u Was i u mnie nie będą się wzajemnie czytać |

**Zasoby:** w `seedInitialWarsawData()` użyjcie **tych samych ID** co `command/resources.ts`, czyli `W1 W2 W3` (woda), `G1 G2` (agregaty), `S1 S2` (schrony), `M1` (punkt medyczny). Pozycje i nazwy są tam podane. Pakiety `RESOURCE_UPDATE` ze Sztabu wskazują zasób po tym ID.

## 2. Agent 2 — serwer mesh i `meshClient`

- **Używajcie tych samych ID węzłów**, bo przyciski Kill Switch i opisy w UI są do nich przypięte: `CC-WAW-01`, `GW-SRD`, `GW-PRA`, `GW-MOK`, `GW-WOL`, `GW-URS`. Pozycje i 11 telefonów są w `visualizer/demoTopology.ts`. Najprościej skopiować tę listę do seeda serwera.
- Węzeł **GW-MOK** jest ustawiony celowo. Po jego wyłączeniu ruch z Mokotowa musi iść korytarzem BLE wzdłuż Puławskiej, a z Ursynowa przekracza TTL=5. To kluczowy moment demo, więc nie przesuwajcie bram bez sprawdzenia tego scenariusza.
- Reguły łączy są takie same jak u Was: BLE ≤1,5 km, telefon↔brama ≤3 km, brama↔brama/Sztab ≤8 km. Łącze telefon↔brama oznaczam jako `LORA_868MHZ`, a telefon↔telefon jako `BLE_P2P`.
- Airtime liczę **dokładnym wzorem Semtech** (`visualizer/loraAirtime.ts`), domyślnie SF9/125 kHz. Ramka 50 B to ok. 330 ms, a nie ~65 ms jak w Waszym zadaniu. Możecie zaimportować `loraTimeOnAirMs()` do serwera (plik nie ma zależności od przeglądarki), żeby liczby w UI i na serwerze były zgodne.
- Format wiadomości JSON jest w `INTEGRATION.md`. Parser jest tolerancyjny: zadziała `type` w dowolnym wariancie zawierającym `TOPOLOGY` / `HOP` / `LOG`, a dane mogą być na górnym poziomie albo w `payload` / `data`.
- Serwer wysyła `TOPOLOGY_SNAPSHOT` po **każdej** zmianie `online` lub `airtimeUsedMs`, bo inaczej wskaźniki duty cycle stoją w miejscu.

## 3. Agent 3 — widok obywatela (WAŻNE dla demo na jednym laptopie)

- `App.tsx` sam podmieni mój `CitizenStub` na Wasz komponent, gdy pojawi się `src/components/citizen/CitizenView.tsx` z `export default` albo `export function CitizenView`. **Komponent nie dostaje propsów** i musi wypełniać rodzica (`h-full`). W split-screen ma ok. 420 px szerokości.
- **Pułapka:** bez serwera Agenta 2 wizualizator i Sztab działają na lokalnym symulatorze w przeglądarce (`meshBus`). Jeśli Wasz widok wyśle pakiet tylko przez `meshClient` (osobne połączenie WS), to **przy braku serwera Sztab i wizualizator go nie zobaczą**. Żeby demo działało w obu trybach, wysyłajcie i odbierajcie przez szynę:

  ```ts
  import { meshBus, useMesh } from '../visualizer/meshBus';
  import { MsgType, HazardCode } from '../../shared/contracts';

  const myNodeId = useMesh((s) => s.myNodeId);                 // „mój telefon” na grafie
  const inbox    = useMesh((s) => s.deliveries[s.myNodeId] ?? []);

  meshBus.send({ type: MsgType.HAZARD_REPORT, senderId: myNodeId, lat, lon,
                 subtype: HazardCode.FLOOD, payloadText: 'Zalana piwnica' }, myNodeId);
  ```

  `meshBus` sam wybiera serwer Agenta 2 albo symulator. Każdy element `inbox` ma `frame.packet: DecodedPacket`, `verified?: boolean` (podpis Sztabu sprawdzony), `hopCount` i `receivedAt`.
- **„Mój telefon”** to `meshBus.state.myNodeId` (domyślnie `AEG-C0DE-5A11`, Wierzbno). Zmiana: `meshBus.setMyNode(id)`. Używajcie go, żeby zielony pierścień na grafie i Wasz widok pokazywały ten sam telefon.
- Formaty payloadu ze Sztabu:
  - `GLOBAL_ALERT`: tekst ≤180 B, `subtype` = `HazardCode`, `lat/lon` = środek strefy. **Promienia strefy nie ma w ramce**, więc rysujcie domyślnie ok. 600 m. Ewentualne dodanie promienia do protokołu wymaga zgody zespołu.
  - `RESOURCE_UPDATE`: `"<ID>:<ACTIVE|LOW|DEPLETED>"`, np. `W1:DEPLETED`. `subtype` = `ResourceCode`.
- Alert, który przyszedł z `verified === false`, **pokazujcie jako odrzucony**. To ochrona przed fałszywymi alarmami, a jury może o nią zapytać.

## 4. Scalanie w jedno repo

- Stack Agenta 4: **Vite 8, React 18, TypeScript (strict, `noUnusedLocals`), Tailwind v4** (`@import "tailwindcss"` w `src/index.css`, **bez** `tailwind.config.js`, plugin `@tailwindcss/vite`), `lucide-react`, `tweetnacl`, `tweetnacl-util`. Jeśli wspólny szkielet ma Tailwind v3, klasy będą działać, ale trzeba zachować konfigurację v4 albo przenieść `@theme` do configu.
- Pliki, które zderzą się przy scalaniu (decyduje osoba odpowiedzialna za szkielet): `package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/main.tsx`, `src/index.css`. Z `index.css` **zachowajcie** animację `.omninode-blink` i tło `body { background:#000 }`, bo moje komponenty ich używają.
- `vite-plugin-pwa` (Service Worker) **nie jest jeszcze dodany**. Powinien go dodać ten, kto składa szkielet, bo inaczej demo „bez internetu” nie przetrwa odświeżenia strony.
- Stan Sztabu jest w `localStorage` pod kluczem `aegis.command.v1`. Przed prezentacją wyczyśćcie go przyciskiem ⟲ w panelu Triage.
- Po scaleniu sprawdźcie chip **„moduły”** w nagłówku (tooltip). Powinien pokazywać `AGENT-1 packetCodec.ts`, `AGENT-1 crypto.ts` i `AGENT-3 CitizenView.tsx`. Jeśli widać „fallback”, nazwa eksportu się nie zgadza.
