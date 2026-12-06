# Notatki zespołu (nie dla agenta)

Specyfikacja dla agenta kodującego jest w `AGENTS.md`. Ten plik to wskazówki dla nas na hackathon BHL (finał w niedzielę o 12:00).

## Jak prowadzić agenta

1. **Buduj etapami.** Najpierw poproś agenta o strukturę plików, warstwę protokołu i bazę offline (kroki 1–3 w `AGENTS.md`), a w drugim kroku o symulator sieci i komponenty UI (kroki 4–6). Dzięki temu model nie utnie kodu w połowie dużego pliku.
2. **Po kroku 2 sprawdź testy protokołu.** Muszą przejść: kodowanie → dekodowanie, weryfikacja podpisu po zmniejszeniu TTL i odszyfrowanie DM.

## Przed prezentacją

* **Telefony muszą wejść przez HTTPS:** `https://<IP-laptopa>:5173`, a nie `http://`. Bez HTTPS nie zadziała Service Worker, skaner QR ani tryb offline. Przy pierwszym wejściu trzeba zaakceptować ostrzeżenie o certyfikacie, więc zróbcie to wcześniej na każdym urządzeniu.
* Laptop i telefony muszą być w jednej sieci (np. hotspot z laptopa). Internet nie jest potrzebny.
* Otwórzcie aplikację raz online, żeby Service Worker zapisał mapę i zasoby, a potem sprawdźcie ją w trybie samolotowym.

## Prezentacja finałowa (5 minut)

Najmocniejszy punkt demo: dwa okna obok siebie (albo telefon i laptop).

* W jednym oknie **Widok Obywatela**: wysyłacie zgłoszenie zagrożenia i szyfrowaną wiadomość P2P do znajomego.
* W drugim oknie **Wizualizator Mesh + Panel Centrali**: klikacie jeden z przekaźników LoRa, żeby go „wyłączyć” (symulacja awarii zasilania). Pokazujecie na żywo, jak pakiety omijają martwy węzeł przez telefony P2P i trafiają do Centrali, jak system odsiewa duplikaty i jak Centrala podpisuje **Alert Globalny**, który od razu zapala czerwoną strefę na mapie obywatela.
* Mówcie uczciwie: aplikacja działa bez internetu, a transmisję radiową symuluje lokalny serwer. Jeśli jury zapyta o fałszywe zgłoszenia, wspomnijcie o ataku Sybil i zabezpieczeniach opisanych w README.
