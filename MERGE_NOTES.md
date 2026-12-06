# MERGE_NOTES — scalenie Agentów 1–4

Źródła: `agent1_merge1.zip` (protokół, krypto, baza), `agent2.zip` (router mesh, klient WS), `agent3.zip` (aplikacja obywatela), `Agent4.zip` (Sztab, wizualizator, shell). Zasada: szkielet i układ katalogów z `workload_distribution.md`, a przy konfliktach wygrywa rozwiązanie lepsze technicznie albo to, które spina najwięcej elementów. Wszystkie zmiany są poniżej z uzasadnieniem.

## 1. Szkielet

| Element | Decyzja | Dlaczego |
|---|---|---|
| Vite / React / Tailwind v4 | z Agenta 4 | jedyny kompletny frontend; `index.css` zachowany (`.omninode-blink`, czarne tło) |
| `package.json` | suma zależności 1–4 | + `maplibre-gl`, `qrcode.react`, `html5-qrcode` (Agent 3 ich używał, ale nie miał `package.json`), `dexie`, `ws`, `serialport` (opcjonalnie), `tsx`, `concurrently`, `fake-indexeddb`, `@types/geojson` |
| Testy | **jeden runner: `node:test` przez `tsx`** | Agent 1 używał Vitest 3, który nie deklaruje Vite 8 jako peera → `npm install` kończyłby się błędem ERESOLVE. Testy Agenta 1 przepięte na `src/test/expect.ts` (API jak w Vitest) |
| PWA | ręczny `public/sw.js` + manifest | `vite-plugin-pwa` też nie obsługuje jeszcze Vite 8; SW rejestrowany tylko w buildzie produkcyjnym |
| `tsconfig` | `tsconfig.json` (aplikacja) + `tsconfig.node.json` (serwer, testy) | `verbatimModuleSyntax` włączone — importy typów jako `import type`, dzięki czemu ten sam kod działa w Vite, tsx i czystym Node |
| Importy | bez rozszerzeń `.ts` | Agent 1 używał `.ts`, reszta nie — jedna konwencja |
| `tweetnacl-util` | import domyślny | nazwane importy (Agent 1) nie działają w Node ESM (pakiet jest CommonJS) — testy w ogóle się nie uruchamiały |
| `package-lock.json` | **nie dołączony** | locki agentów były sprzeczne; wygeneruje się przy pierwszym `npm install` |

## 2. Konflikty między agentami i jak je rozwiązano

### 2.1 Limity ramki (codec ↔ router)
Codec Agenta 1 dopuszczał 180 B payloadu dla każdego typu, router Agenta 2 stosował limity per typ z `AGENTS.md` (alert 150, zgłoszenie 64, zasób 32, DM 210, ACK 8) i odrzucał resztę. Agent 4 dodawał 16-bajtowy „MAC” do DM-ów i 64 B podpisu do aktualizacji zasobów, czego router nie przyjmował (zła długość).
→ Nowy `src/shared/protocolLimits.ts` — jedna tabela dla wszystkich. Dozwolone końcówki: alert 64 B, aktualizacja zasobu 0/64 B, reszta 0 B. Nowy test sprawdza, że **każda ramka z kodeka przechodzi walidację routera**.

### 2.2 Podpis alertów
Agent 1 i 4 podpisywali sam tekst (`payloadText`). Atakujący mógł więc wziąć prawdziwy alert i rozesłać go z innymi współrzędnymi (strefa zagrożenia w innym miejscu), a podpis nadal by się zgadzał. Agent 2 w `AGENTS.md` opisał lepsze rozwiązanie.
→ Podpis Ed25519 obejmuje **całą ramkę z wyzerowanym bajtem 1 (Priority/TTL)**: `crypto.signFrame` / `verifyFrame`, `packetCodec.encodeSignedPacket`. Przekaźniki mogą zmniejszać TTL, ale każda inna zmiana (tekst, lat/lon, typ, czas) unieważnia podpis. Testy: podpis przeżywa TTL−3, a przesunięcie lat już nie.

### 2.3 DM i ACK w ramce
Agent 1 wysyłał DM jako Base64 w polu tekstowym (+33% bajtów, maks. 95 B tekstu). → DM idą jako **surowe bajty** (nonce ‖ box), maks. 170 B tekstu, ok. 25% mniej czasu w eterze. ACK = surowe 8 B Packet_ID. API się nie zmieniło: `payloadText` dalej jest Base64 / hex.

### 2.4 ID węzłów i topologia
Agent 2: `CC-WARSZAWA`, `GW-MOKOTOW`, `PH-SIM-1`… Agent 4: `CC-WAW-01`, `GW-MOK`, `AEG-…`, inne pozycje. Kill Switch w UI pokazywał węzły, których serwer nie znał.
→ **Jedna topologia**: `src/components/visualizer/demoTopology.ts` (Agent 4: korytarz BLE wzdłuż Puławskiej, Ursynów poza TTL po awarii GW-MOK). `server/warsawTopology.ts` ją importuje. Testy symulatora Agenta 2 przepisane na tę topologię, plus nowy test „Ursynów poza zasięgiem TTL”.
→ Sztab: `CC-WAW` zamiast `CC-WAW-01` — 9 znaków nie mieściło się w 6-bajtowym Sender_ID i po dekodowaniu wychodziło `CC-WAW` (filtry „nie od Sztabu” przestawały działać).

### 2.5 Zasoby (ID i format)
Trzy wersje: Agent 1 `RES-WATER-PW` + `ID|STATUS`, Agent 3 `res-pw-water`, Agent 4 `W1…M1` + `W1:DEPLETED`.
→ ID Agenta 4 (wskazane w HANDOFF), pozycje Agenta 4, opisy pojemności Agenta 1. Status rozszerzony o `LOW`. Parser przyjmuje `:` oraz starsze `|`. Telefony stosują **tylko podpisane przez Sztab** aktualizacje, bo inaczej każdy mógłby „wyczerpać” punkt wody.

### 2.6 Widok obywatela nie był podłączony
`CitizenView` (Agent 3) przyjmuje opcjonalny prop `bridge`, a bez niego działa na danych demo w pamięci. Shell (Agent 4) renderował go bez propsów, więc zgłoszenia, alerty i DM-y nie trafiały do sieci.
→ Nowy `shell/useCitizenBridge.ts`: tożsamość i E2EE (Agent 1), IndexedDB (Agent 1), transport `meshBus` (Agent 4: symulator lub router Agenta 2). „Mój telefon” = węzeł `myNodeId` na grafie. Zmiana lokalizacji w zakładce „Mój status” przesuwa węzeł na grafie. Status łącza (LoRa / BLE / kolejka) jest liczony z prawdziwych łączy, więc po wyłączeniu GW-MOK zmienia się na żywo.
→ `shell/CitizenStub.tsx` usunięty, a autodetekcja modułów przez `import.meta.glob` zastąpiona zwykłymi importami. Zapasowy codec Agenta 4 był niezgodny z Agentem 1 (inne pakowanie Sender_ID), więc z `frameCodec.ts` zostały tylko pomocnicze funkcje UI.

### 2.7 Shell ↔ router Agenta 2
`meshBus` w trybie zdalnym nie rozumiał formatu serwera (`{type, topology:{nodes}}`), wysyłał nieobsługiwane `INJECT_FROM`, `SET_SPREADING_FACTOR`, `RESET_AIRTIME` i uznawał każdą ramkę binarną za dostarczoną do Sztabu.
→ Router obsługuje teraz `INJECT_FROM` (demo na jednym laptopie: nadawanie z telefonu obywatela), `SET_SPREADING_FACTOR`, `RESET_AIRTIME`. `PACKET_DELIVERED` niesie `frameHex` i `msgType`, a `PACKET_HOP` niesie `msgType` i `frameBytes`. Bus rozdaje dostawy wszystkim węzłom, liczy statystyki i bajty w eterze oraz opróżnia kolejkę offline z właściwych węzłów, w kolejności priorytetów.
→ Adres routera: ten sam origin `/mesh` (proxy Vite → :8080), więc na telefonach przez HTTPS działa `wss://`.

### 2.8 Pozostałe poprawki
- **DB (Agent 1):** odrzucony (fałszywy) alert nie jest oznaczany jako „widziany”. Wcześniej atakujący mógł skopiować Packet_ID prawdziwego alertu, wysłać fałszywkę pierwszy i prawdziwy alert byłby odrzucony jako duplikat.
- **Kontakty (Agent 3):** dodanie samego ID tworzyło fałszywy klucz `pub-…`, a szyfrowanie wtedy nie działało. Teraz wymagany jest pełny klucz X25519 i zgodność `ID = odcisk klucza`. Demo-znajomy Agenta 3 miał nieprawdziwy klucz → teraz to „Anna” z deterministycznymi kluczami Agenta 1.
- **Demo-znajomi** (`shell/demoPeers.ts`): Anna i Marek siedzą na prawdziwych węzłach, odszyfrowują DM swoim kluczem, odsyłają ACK przez mesh i odpowiadają zaszyfrowaną wiadomością.
- **Nowy scenariusz „Atak: fałszywy alert Sztabu”** + baner „ZABLOKOWANO FAŁSZYWY ALERT” u obywatela.
- **Sztab:** licznik bajtów alertu = 150 B (limit ramki), wysyłka blokowana powyżej limitu zamiast cichego obcinania.
- **Test QoS:** DM-y w teście mają rozmiar prawdziwego szyfrogramu (wcześniej tekst, którego codec nie przyjmował).
- Pola notatek dopasowane do limitów (zgłoszenie 60 znaków, czat 120 znaków; ucinanie bajtowe przy wysyłce).

## 3. Weryfikacja

- `npm run typecheck` — oba projekty TS bez błędów.
- 50 testów (`node:test`) przechodzi: codec, krypto, deduplikator, baza offline, symulator, walidacja ramek, klient WS, nowe testy zgodności codec↔router i protokołu routera.
- Przebieg demo sprawdzony bez przeglądarki w **obu trybach** (symulator w przeglądarce i prawdziwy router): zgłoszenie po awarii GW-MOK trafia do Sztabu w 4 skokach; alert jest zweryfikowany na telefonie; `W1:DEPLETED` dochodzi podpisane; fałszywy alert jest odrzucony; DM do Anny → ACK + odpowiedź.
- **Nie sprawdzone u mnie:** wygląd w przeglądarce i `vite build`, bo środowisko scalania nie miało dostępu do npm (brakowało `maplibre-gl`, `qrcode.react`, `html5-qrcode`; typy sprawdzone na zaślepkach). Po `npm install` uruchomcie `npm run build` i przeklikajcie scenariusz demo.

## 4. Świadomie niezrobione (propozycje)

- Packet_ID liczony z treści ramki (`AGENTS.md` §3), który pozwoliłby przekaźnikom odrzucać podrobione kopie już na poziomie sieci.
- Kompresja Unishox2 tekstów.
- 48-bitowe ID użytkownika z klucza Ed25519 (`AEG-XXXX-XXXX-XXXX`, jak w `AGENTS.md`). Zostało 32-bitowe z klucza X25519 (Agent 1), bo na nim opiera się UI i QR.
- Promień strefy alertu w ramce (kontrakt go nie ma, telefony rysują domyślne 600 m).
- Ograniczenia anty-Sybil per brama wejściowa (opisane w `AGENTS.md`).
- Agent 1 (`protocol/deduplicator.ts`) i Agent 4 (`command/triageEngine.ts`) mają dwie implementacje klastrowania. UI używa wersji Agenta 4 (polskie etykiety, rozrzut, notatki), a wersja Agenta 1 jest pokryta testami. Do ujednolicenia po hackathonie.
