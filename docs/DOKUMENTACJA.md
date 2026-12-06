# OmniNode — dokumentacja projektu

**Best Hacking League 2026 · Software · „Cyfrowa Tarcza: Systemy Odporne na Kryzys”**

> **Główny pomysł projektu: komunikacja bez internetu.**
> OmniNode pozwala ludziom i służbom porozumiewać się, gdy sieć komórkowa i internet przestają
> działać. Telefony przekazują wiadomości przez **Bluetooth** do najbliższej bramy **LoRa 868 MHz**,
> a bramy niosą je kilometrami przez miasto — bez masztów komórkowych, bez chmury i bez serwera
> w internecie. Ta łączność offline jest rdzeniem projektu; wszystkie pozostałe funkcje są na niej
> zbudowane.

Na tej sieci działają funkcje dodatkowe: zgłaszanie zagrożeń i ich weryfikacja przez Sztab
Kryzysowy (wyzwanie BHL „Weryfikacja zagrożeń”), podpisane alerty dla mieszkańców, mapa punktów
pomocy i szyfrowany czat z bliskimi. Każda z nich działa dlatego, że wiadomość potrafi dotrzeć
do celu bez internetu — także wtedy, gdy część bram ulegnie awarii, a telefon adresata jest
wyłączony.

**Założenie:** zakładamy dostęp do **optymalnie rozstawionej sieci bram LoRa**, która pokrywa
całe miasto. Bramy stoją w regularnej siatce, tak że każda ma łączność radiową z sąsiednimi
(w demo: siatka sześciokątna co 3,5 km przy zasięgu LoRa 4,5 km, 20 bram dla Warszawy).

Spis treści:

1. [Problem](#1-problem)
2. [Rozwiązanie: proces od zgłoszenia do reakcji](#2-rozwiązanie-proces-od-zgłoszenia-do-reakcji)
3. [Funkcje](#3-funkcje)
4. [Architektura](#4-architektura)
5. [Wykorzystane technologie](#5-wykorzystane-technologie)
6. [Wykorzystane rozwiązania](#6-wykorzystane-rozwiązania)
7. [Testy](#7-testy)
8. [Uruchomienie](#8-uruchomienie)
9. [Co jest symulowane i znane ograniczenia](#9-co-jest-symulowane-i-znane-ograniczenia)
10. [Odniesienie do kryteriów oceny](#10-odniesienie-do-kryteriów-oceny)
11. [Źródła, licencje i narzędzia](#11-źródła-licencje-i-narzędzia)

---

## 1. Problem

Przy blackoucie, powodzi czy awarii masztów sieć komórkowa i internet znikają w pierwszych
minutach. Mieszkańcy nie mogą wezwać pomocy ani dać znać bliskim. Sztab nie wie, gdzie jest
zagrożenie, a pojedyncze fałszywe zgłoszenie może skierować służby w złe miejsce.
Scentralizowane aplikacje w chmurze w tej sytuacji przestają działać.

## 2. Rozwiązanie: proces od zgłoszenia do reakcji

1. **Zgłoszenie.** Mieszkaniec dotyka „ZGŁOŚ ZAGROŻENIE” i rodzaj (np. „Zalanie”): dwa
   dotknięcia. Zgłoszenie zawsze ma pozycję z GPS telefonu, więc nie da się zgłosić zagrożenia
   z innego miejsca.
2. **Transport bez internetu.** Telefon koduje zgłoszenie w ramkę binarną (ok. 50–60 B zamiast
   ponad 300 B w JSON). Ramka idzie przez Bluetooth do najbliższej bramy LoRa, a potem
   szkieletem bram do Sztabu.
3. **Weryfikacja.** Sztab grupuje zgłoszenia tej samej kategorii z promienia 250 m i 30 minut.
   Liczy **unikalnych nadawców**, więc jeden telefon wysyłający 10 zgłoszeń nie podniesie
   wiarygodności. Wiele zgłoszeń z jednego telefonu jest oznaczone jako podejrzane.
4. **Decyzja.** Dyspozytor klika „Wyślij alert” albo „Odrzuć”. Alert nigdy nie wychodzi
   automatycznie.
5. **Reakcja.** Alert jest podpisany kluczem Sztabu (Ed25519). Każdy telefon sprawdza podpis
   i dopiero wtedy pokazuje czerwoną strefę na mapie. Podrobiony alert zostaje odrzucony.

Równolegle mieszkańcy piszą do bliskich szyfrowane wiadomości, które sieć dostarcza tam,
gdzie adresat najpewniej jest (dom, praca, szkoła według pory dnia).

## 3. Funkcje

### Aplikacja mieszkańca (telefon, PWA)

| Ekran | Funkcje |
|---|---|
| Logowanie | tylko imię; konto powstaje lokalnie (klucze kryptograficzne), bez serwera i numeru telefonu |
| Twoje miejsca | dom (wymagany), praca, szkoła — adres, wskazanie na mapie albo GPS; pobranie mapy offline |
| Mapa | mapa Warszawy offline; punkty pomocy (woda, agregaty prądotwórcze, punkty medyczne, schronienia) i strefy zagrożeń; filtry „Wszystko / Pomoc / Zagrożenia”; zgłoszenie zagrożenia w dwóch dotknięciach |
| Wiadomości | lista rozmów z licznikiem nieprzeczytanych; szyfrowany czat; potwierdzenie doręczenia |
| Profil | własny kod QR do dodania do znajomych; miejsca; pobieranie mapy offline |

Dodanie znajomego: jedna osoba skanuje kod QR drugiej, a druga dostaje okno
„Potwierdź / Odrzuć”. Dopiero po potwierdzeniu obie strony mają swoje klucze.

### Pulpit Sztabu Kryzysowego (laptop)

- Mapa zgłoszeń z grupowaniem w incydenty i poziomem pewności: niezweryfikowane,
  prawdopodobne, potwierdzone.
- Decyzja dyspozytora (wyślij alert / odrzuć / cofnij decyzję).
- Gotowe szablony alertów (np. „Ewakuacja — zalanie”, „Brak prądu”, „Pożar”) z miejscem
  wskazanym na mapie.
- Lista wysłanych alertów. W symulatorze sieci widać, ile telefonów przyjęło alert, a ile go
  odrzuciło (np. podrobiony).

### Symulator sieci (laptop)

- Mapa wszystkich węzłów: 20 bram LoRa w regularnej siatce sześciokątnej co 3,5 km,
  150 telefonów, Sztab i prawdziwe telefony uczestników jako osobne węzły.
- Animacja każdego przeskoku paczki (zwolnione tempo do prezentacji).
- Awaria bramy jednym kliknięciem i obserwacja objazdu; naprawa wszystkich bram.
- Panel przebiegu: trasa, rodzaj łącza na każdym przeskoku, gdzie sieć szukała adresata.

## 4. Architektura

```
┌──────────────────────── przeglądarka (PWA) ─────────────────────────┐
│  Aplikacja mieszkańca        Pulpit Sztabu + Symulator sieci        │
│          │                                │                         │
│          └──────────► meshBus ◄───────────┘                         │
│                        │   (bez routera: symulator w przeglądarce)  │
│  protocol/: kodek OMNI-BIN-v1 · kryptografia · deduplikacja         │
│  db/: baza offline (IndexedDB) · map/: mapa offline (Cache Storage) │
│  sw.js: Service Worker — aplikacja działa bez internetu             │
└────────────────────────────┬────────────────────────────────────────┘
                             │ WebSocket /mesh (lokalna sieć Wi-Fi)
┌────────────────────────────▼────────────────────────────────────────┐
│ Router mesh (Node.js): symulacja łączy BLE i LoRa, trasowanie,      │
│ TTL, kolejki priorytetów, budżet duty cycle, Store & Forward,       │
│ skrzynka dla uśpionych telefonów, most USB do prawdziwej płytki LoRa│
└─────────────────────────────────────────────────────────────────────┘
```

- **Router** (`server/`) symuluje fale radiowe. Każdy telefon uczestnika łączy się z nim przez
  lokalną sieć Wi-Fi (bez internetu) i dostaje w nim własny węzeł.
- **Bez routera** aplikacja przełącza się na ten sam symulator uruchomiony w przeglądarce
  (`?mesh=local`), z tą samą topologią i regułami.
- **Trasowanie** (`src/network/routing.ts`) to wspólny kod dla routera i symulatora
  w przeglądarce.
- **Wspólne limity protokołu** (`src/shared/protocolLimits.ts`) używane przez kodek, router
  i interfejs.

## 5. Wykorzystane technologie

| Obszar | Technologia | Wersja | Do czego |
|---|---|---|---|
| Język | TypeScript | 7.0 | cały kod: aplikacja, router, testy |
| Interfejs | React | 18.3 | widoki mieszkańca, Sztabu i symulatora |
| Style | Tailwind CSS | 4.3 | wysoki kontrast, tryb jasny i ciemny |
| Ikony | lucide-react | 1.88 | ikony interfejsu |
| Budowanie | Vite | 8.4 | serwer deweloperski (HTTPS dla telefonów), build produkcyjny, proxy WebSocket |
| Aplikacja offline | Service Worker + Web App Manifest | — | instalacja na telefonie, działanie bez internetu |
| Baza offline | Dexie (IndexedDB) | 4.0 | wiadomości, zgłoszenia, zasoby, kontakty, kolejka wysyłki, widziane pakiety |
| Mapa | MapLibre GL | 5.6 | renderowanie mapy wektorowej |
| Dane mapy | OpenStreetMap przez OpenFreeMap | — | kafle wektorowe Warszawy, zapisywane w Cache Storage do pracy offline |
| Kryptografia | tweetnacl (NaCl) | 1.0 | podpisy Ed25519, szyfrowanie X25519 + XSalsa20-Poly1305 |
| Kody QR | qrcode.react, html5-qrcode | 4.2, 2.3 | wyświetlanie i skanowanie kodu znajomego |
| Router mesh | Node.js + ws | ws 8.18 | serwer WebSocket, symulacja sieci, heartbeat |
| Sprzęt (opcjonalnie) | serialport, Web Serial API | 13.0 | most USB do płytki ESP32 + SX126x (LoRa) |
| Uruchamianie | tsx, concurrently | 4.20, 9.1 | uruchamianie TypeScriptu bez kompilacji, router i aplikacja jednym poleceniem |
| Testy | node:test, fake-indexeddb | Node 24 | testy jednostkowe i integracyjne |

## 6. Wykorzystane rozwiązania

### 6.1. Offline-first

- **Service Worker** (`public/sw.js`) zapisuje aplikację przy pierwszym otwarciu. Potem działa
  w trybie samolotowym.
- **Mapa offline** (`src/map/offlineMap.ts`): Warszawa do zoomu 14 (ok. 30–60 MB) pobierana
  jednym przyciskiem przed kryzysem. Bez internetu mapa czyta tylko z pamięci telefonu.
- **Wszystkie dane lokalnie** w IndexedDB: konto i klucze, kontakty, wiadomości, zgłoszenia,
  stan punktów pomocy. Żaden serwer nie przechowuje kont.
- **Brak chmury:** do działania wystarczy laptop z routerem w lokalnej sieci, a docelowo
  same bramy LoRa.

### 6.2. Minimalizacja transferu

- **Własny protokół binarny OMNI-BIN-v1:** nagłówek 36 B, maksymalna ramka 255 B (limit LoRa).
  Zgłoszenie z krótką notatką ma ok. 50–60 B zamiast ponad 300 B w JSON (ok. −80%).
  Współrzędne to liczby całkowite (int32 × 10⁶), a kategorie to jeden bajt.
- **Trasowanie zamiast zalewania sieci:** paczkę nadaje tylko węzeł na trasie, do jednego
  następnika. Jedna wiadomość to kilka transmisji zamiast setek. Do wszystkich rozgłaszane są
  tylko podpisane alerty i zmiany zasobów.
- **Bluetooth tylko do najbliższej bramy:** telefony nie przekazują sobie paczki przez pół miasta.
- **Limity wiadomości:** maks. 170 B tekstu na wiadomość i 5 wiadomości na minutę.

Szczegóły formatu ramki są w [README](../README.md#protokół-omni-bin-v1).

### 6.3. Priorytetyzacja

| Priorytet | Typ | Zasada |
|---|---|---|
| P0 | alert Sztabu | zawsze pierwszy w kolejce; osobny budżet czasu nadawania (10%, pasmo 869,4–869,65 MHz) |
| P1 | zgłoszenie zagrożenia | przed zasobami i czatem |
| P2 | zmiana stanu punktu pomocy | — |
| P3 | wiadomość prywatna, potwierdzenie | najniższy |

Każdy węzeł ma 4 kolejki. Po odzyskaniu łączności telefon wysyła zaległe paczki w kolejności
P0 → P3. Czas zajęcia eteru (airtime) jest liczony wzorem Semtech AN1200.13, a budżet
według normy ETSI EN 300 220 (1% dla P1–P3). W demo budżet jest tylko liczony i pokazywany,
nie blokuje nadawania.

### 6.4. Trasowanie i odporność na awarie węzłów

Algorytm (`planRoute` w `src/network/routing.ts`) liczy trasę od nowa na każdym przeskoku,
więc awaria bramy w trakcie podróży paczki tylko zmienia drogę.

1. Telefon → najbliższa brama LoRa (najmniej przeskoków Bluetooth). Brak bramy w zasięgu →
   paczka czeka w telefonie.
2. Zgłoszenia → szkieletem bram do Sztabu.
3. Wiadomość do osoby:
    1. adresat najwyżej 2 przeskoki Bluetooth od nadawcy albo od jego bramy → doręczenie od razu;
    2. inaczej bramy przy miejscach adresata, kolejność według pory dnia: w dni robocze
       8–16 szkoła i praca, poza tym dom; w każdej sieć szuka adresata do 3 przeskoków;
    3. inaczej brama przy ostatniej znanej pozycji adresata;
    4. inaczej paczka czeka w bramie najbardziej prawdopodobnego miejsca (Store & Forward).

### 6.5. Synchronizacja po odzyskaniu łącza i konflikty danych

- **Kolejka wysyłki** (`src/network/meshClient.ts`): bez łączności paczki trafiają do trwałej
  kolejki i są wysyłane po powrocie sieci według priorytetu. Ponowne łączenie z narastającym
  odstępem 0,5–10 s. Przy przepełnieniu najpierw usuwane są najstarsze paczki P3.
- **Deduplikacja:** każda paczka ma 64-bitowy Packet_ID. Router pamięta ostatnie 5000 ID,
  telefon zapisuje widziane ID w IndexedDB. Ta sama paczka, która dotrze dwiema drogami
  albo zostanie wysłana ponownie po powrocie sieci, jest zapisana raz.
- **Podrobione paczki nie blokują prawdziwych:** paczka z błędnym podpisem nie jest oznaczana
  jako widziana. Napastnik nie może więc „zająć” Packet_ID prawdziwego alertu.
- **Potwierdzenia doręczenia (ACK):** odbiorca odsyła potwierdzenie, a nadawca oznacza
  wiadomość jako doręczoną i usuwa ją z kolejki.
- **Uśpione telefony:** router co 5 s sprawdza, czy telefon żyje. Wyłączony telefon szybko
  przestaje być celem trasy, a wiadomości czekają w bramie. Doręczone w tym czasie paczki
  router trzyma w skrzynce (do 80 paczek, do 6 godzin) i wysyła je od razu po ponownym
  połączeniu. Aplikacja sama wznawia połączenie po wybudzeniu telefonu.
- **Jedno źródło prawdy dla zasobów:** stan punktów pomocy może zmieniać tylko Sztab
  (podpisane aktualizacje). Telefony nie edytują wspólnych danych, więc nie powstają między
  nimi sprzeczne wersje.
- **Kolejność aktualizacji:** paczki przechowane w bramach docierają po powrocie sieci
  w dowolnej kolejności. Telefon porównuje znacznik czasu Sztabu z zapisanym stanem
  i pomija aktualizację starszą niż ten stan, więc zawsze wygrywa najnowsza decyzja Sztabu.
  Porównywane są tylko znaczniki czasu Sztabu, więc różnice zegarów telefonów nie mają
  znaczenia. Stan startowy ma czas 0, więc zastąpi go każda prawdziwa aktualizacja.

### 6.6. Weryfikacja zgłoszeń i ochrona przed fałszywymi alarmami

- Grupowanie zgłoszeń: ta sama kategoria, do 250 m od środka incydentu, do 30 minut
  (`src/components/command/triageEngine.ts`).
- Poziom pewności liczony z **unikalnych nadawców**: 1 — niezweryfikowane,
  2 — prawdopodobne, 3+ — potwierdzone.
- Wiele zgłoszeń z jednego telefonu jest oznaczone jako podejrzane.
- Zgłoszenie zawsze z bieżącej pozycji telefonu: brak możliwości wskazania innego miejsca.
- Alert zawsze wymaga decyzji dyspozytora; automatycznie podnoszony jest tylko poziom pewności.

### 6.7. Bezpieczeństwo

- **Tożsamość bez serwera:** przy pierwszym uruchomieniu powstają klucze Ed25519 i X25519.
  Identyfikator użytkownika (`AEG-XXXX-XXXX`) to odcisk klucza publicznego.
- **Szyfrowanie od końca do końca:** NaCl box (X25519 + XSalsa20-Poly1305). Bramy i inne
  telefony przenoszą tylko szyfrogram.
- **Podpisane alerty i zasoby:** Ed25519 nad całą ramką z wyzerowanym bajtem TTL.
  Przekaźnik może zmniejszyć TTL, ale każda zmiana treści, miejsca lub czasu unieważnia podpis.
- **Zaproszenia do znajomych:** zaszyfrowane, z kluczem nadawcy; aplikacja sprawdza, że
  identyfikator pasuje do klucza, a odbiorca musi zaproszenie potwierdzić.

### 6.8. Oszczędzanie energii

- Telefon nadaje przez Bluetooth tylko do najbliższej bramy, a nie przez całe miasto.
- Trasowanie zamiast zalewania sieci: większość telefonów w ogóle nie nadaje cudzych paczek.
- Krótkie ramki binarne skracają czas nadawania: ramka 50 B przy SF9 to ok. 329 ms.
- Tryb ciemny z granatową mapą zmniejsza zużycie energii na ekranach OLED.

### 6.9. Projekt interfejsu

- Najważniejsza akcja (zgłoszenie) to duży czerwony przycisk na mapie i dwa dotknięcia.
- Trzy zakładki na dole ekranu: Mapa, Wiadomości, Profil.
- Duże pola dotyku (min. 48 px), wysoki kontrast, tryb jasny i ciemny.
- Wszystkie napisy po polsku, bez żargonu technicznego.
- Alert Sztabu z oznaczeniem „zweryfikowany” i czerwoną strefą na mapie.

## 7. Testy

69 testów (`npm test`, wszystkie przechodzą):

| Plik | Testy | Co sprawdza |
|---|---|---|
| `src/protocol/__tests__/packetCodec.test.ts` | 10 | kodowanie i dekodowanie ramek, limity, podpis po zmianie TTL |
| `src/protocol/__tests__/crypto.test.ts` | 4 | podpisy, szyfrowanie wiadomości, zaproszenia do znajomych |
| `src/protocol/__tests__/deduplicator.test.ts` | 3 | odrzucanie duplikatów |
| `src/db/__tests__/offlineStore.test.ts` | 7 | baza offline, odrzucanie niepodpisanych alertów, aktualizacje zasobów w złej kolejności |
| `src/network/__tests__/frameHeader.test.ts` | 7 | walidacja ramek w routerze |
| `src/network/__tests__/routing.test.ts` | 13 | trasowanie: bramy, miejsca adresata, pora dnia, awarie |
| `src/network/__tests__/meshClient.integration.test.ts` | 4 | klient WebSocket z prawdziwym routerem, awarie bram |
| `server/__tests__/meshSimulator.test.ts` | 17 | symulator: topologia, TTL, kolejki, Store & Forward |
| `server/__tests__/routerProtocol.test.ts` | 4 | protokół routera, wiadomość między dwoma telefonami, uśpiony telefon |

Sprawdzenie typów: `npm run typecheck`.

## 8. Uruchomienie

```bash
npm install
npm run dev:all        # router (ws :8080) + aplikacja na porcie 5173 (HTTPS, gdy jest certyfikat)
```

- **Telefony:** laptop i telefony w jednej sieci Wi-Fi (np. hotspot), internet niepotrzebny.
  Raz `npm run cert`, potem na telefonie `https://<IP laptopa>:5173`.
- **Konto Sztabu (demo):** login `sztab`, hasło `sztab2026`.
- **Bez routera:** `npm run dev` — symulator w przeglądarce.
- **Tryb offline:** `npm run build && npm run preview`, otworzyć raz online, potem działa
  w trybie samolotowym.

Pełna instrukcja: [README](../README.md).

## 9. Co jest symulowane i znane ograniczenia

Założenie projektu: mamy dostęp do optymalnie rozstawionej sieci bram LoRa pokrywającej całe
miasto (regularna siatka, każda brama w zasięgu sąsiednich). Projekt nie obejmuje planowania
rozmieszczenia bram; trasowanie radzi sobie jednak z awarią pojedynczych bram w tej sieci.

| Prawdziwe | Symulowane |
|---|---|
| aplikacja na telefonach, kodowanie binarne, kryptografia, baza offline, Service Worker, mapa offline | łącza radiowe BLE i LoRa (router w Node.js zamiast fal radiowych) |
| trasowanie, TTL, kolejki priorytetów, deduplikacja, Store & Forward | 150 telefonów i 20 bram w Warszawie |
| weryfikacja podpisów i szyfrowanie na każdym telefonie | znajomi demo „Anna” i „Marek” (z prawdziwymi kluczami) |

Znane ograniczenia:

- Atak Sybil: nowa tożsamość jest darmowa, więc jedna osoba z wieloma telefonami może
  podnieść pewność zgłoszenia.
- Identyfikator użytkownika ma 32 bity — przy bardzo dużej skali możliwe kolizje.
- Packet_ID jest losowy, a nie wyliczany z treści ramki.
- Klucz prywatny Sztabu jest w demo w kodzie; produkcyjnie powinien być w module HSM.
- Router trzyma stan w pamięci: po restarcie znika skrzynka dla uśpionych telefonów
  (dane na telefonach zostają).
- Budżet duty cycle jest liczony i pokazywany, ale nie blokuje nadawania.

## 10. Odniesienie do kryteriów oceny

| Kryterium | Co w projekcie |
|---|---|
| Pomysłowość i innowacyjność (30%) | hybrydowa sieć BLE + LoRa; trasowanie według miejsc adresata i pory dnia; dynamiczne omijanie awarii bram; odsiewanie fałszywych alarmów po unikalnych nadawcach; podpisane alerty |
| Związek z tematyką (20%) | działanie bez internetu i chmury; protokół binarny (−80% danych); priorytety P0–P3; Store & Forward; mniej transmisji dzięki trasowaniu |
| Praktyczne zastosowanie (20%) | pełny proces: zgłoszenie → weryfikacja → decyzja → alert u mieszkańców; mapa punktów pomocy; szyfrowany kontakt z bliskimi |
| Design i łatwość interakcji (20%) | zgłoszenie w dwóch dotknięciach; trzy zakładki; duże przyciski; wysoki kontrast; tryb ciemny |
| Kompletność i wartość wdrożeniowa (10%) | 69 testów; deduplikacja, kolejka i rozwiązywanie konfliktów po odzyskaniu sieci; dostarczanie do uśpionych telefonów; most USB do prawdziwego sprzętu LoRa |

## 11. Źródła, licencje i narzędzia

Cały kod projektu powstał podczas hackathonu (5–6 grudnia 2026). Korzystamy wyłącznie
z publicznie dostępnych bibliotek open source na licencjach zezwalających na takie użycie:

| Biblioteka | Licencja |
|---|---|
| React, React DOM, Vite, Tailwind CSS, ws, serialport, tsx, concurrently | MIT |
| Dexie, html5-qrcode, TypeScript, fake-indexeddb | Apache-2.0 |
| MapLibre GL | BSD-3-Clause |
| lucide-react, qrcode.react | ISC |
| tweetnacl, tweetnacl-util | Unlicense (domena publiczna) |

Żadna zależność nie jest na licencji typu GPL.

**Dane mapy:** © współtwórcy OpenStreetMap, licencja ODbL; kafle wektorowe z serwisu
OpenFreeMap. Podpis „© OpenStreetMap · OpenFreeMap” jest widoczny na każdej mapie w aplikacji.

**Wzory i normy:** czas nadawania LoRa liczony wzorem z noty Semtech AN1200.13; budżet czasu
nadawania według normy ETSI EN 300 220.

**Narzędzia AI:** przy tworzeniu kodu i dokumentacji zespół korzystał z asystentów AI
(dozwolone w §3 ust. 2 lit. b regulaminu BHL). Podział pracy i specyfikacje dla nich są
w `AGENTS.md` i `docs/workload_distribution.md`.
