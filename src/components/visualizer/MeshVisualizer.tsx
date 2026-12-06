// Symulator sieci mesh: mapa topologii na żywo + awarie węzłów + scenariusze demo
// + przebieg ostatniego zdarzenia („co się dzieje pod spodem”).

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Play, Power, PowerOff, Radio, Send, Smartphone, Snail, X } from 'lucide-react';
import { MsgType } from '../../shared/contracts';
import { PLACE_LABEL } from '../../network/routing';
import { COMMAND_CENTER_ID } from './demoTopology';
import { clock } from './labels';
import { labelOf, meshBus, type MeshState, type PacketTrace, SLOW_HOP_MS, HOP_MS, useMesh } from './meshBus';
import { FAR_PHONE_ID, FRIEND_NAME, type PacketDemo, restoreAllNodes, sendSinglePacket } from './scenarios';
import { TacticalMapBase, type TacticalMapHandle } from './TacticalMapBase';
import { TopologyLayer } from './TopologyLayer';

/** Trasa (pierwsze dotarcie) od nadawcy do celu ostatniego zdarzenia, z drzewa tras. */
function tracePath(s: MeshState, tr: PacketTrace | null): string[] | null {
  if (!tr?.targetNodeId) return null;
  const tree = s.routeTree[tr.packetId];
  if (!tree || !tree[tr.targetNodeId]) return null;
  const path = [tr.targetNodeId];
  let cur = tr.targetNodeId;
  for (let i = 0; i < 64 && tree[cur] && cur !== tr.originNodeId; i++) {
    cur = tree[cur];
    path.unshift(cur);
  }
  return path[0] === tr.originNodeId ? path : null;
}

const TYPE_TITLE: Record<MsgType, string> = {
  [MsgType.GLOBAL_ALERT]: 'Alert Sztabu',
  [MsgType.HAZARD_REPORT]: 'Zgłoszenie zagrożenia',
  [MsgType.RESOURCE_UPDATE]: 'Aktualizacja zasobów',
  [MsgType.P2P_DM]: 'Wiadomość prywatna',
  [MsgType.ACK]: 'Potwierdzenie',
};

const TYPE_ICON: Record<MsgType, string> = {
  [MsgType.GLOBAL_ALERT]: '📢',
  [MsgType.HAZARD_REPORT]: '⚠️',
  [MsgType.RESOURCE_UPDATE]: '📦',
  [MsgType.P2P_DM]: '✉️',
  [MsgType.ACK]: '✓',
};

export default function MeshVisualizer() {
  const s = useMesh((x) => x);
  const mapRef = useRef<TacticalMapHandle>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [replay, setReplay] = useState<{ path: string[]; startedAt: number } | null>(null);
  const [demo, setDemo] = useState<PacketDemo>('report');
  const tr = s.trace;
  const path = useMemo(() => tracePath(s, tr), [s.routeTree, tr]); // eslint-disable-line react-hooks/exhaustive-deps
  const routePairs = useMemo(() => (path ? path.slice(1).map((b, i) => [path[i], b] as [string, string]) : []), [path]);
  const hopMs = s.slowMotion ? SLOW_HOP_MS : HOP_MS;

  // W zwolnionym tempie po dotarciu do celu jedna kropka przechodzi całą trasę jeszcze raz.
  const replayedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!s.slowMotion || !path || !tr || replayedFor.current === tr.packetId) return;
    replayedFor.current = tr.packetId;
    setReplay({ path, startedAt: performance.now() + 600 });
  }, [path, tr, s.slowMotion]);

  const selected = s.nodes.find((n) => n.id === selectedId) ?? null;
  const gateways = s.nodes.filter((n) => n.type === 'LORA_GATEWAY');
  const offline = s.nodes.filter((n) => !n.online).length;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 lg:flex-row">
      <div className="relative min-h-[360px] flex-1 overflow-hidden rounded-lg border border-slate-800">
        <TacticalMapBase ref={mapRef} className="h-full w-full" onMapClick={() => setSelectedId(null)}>
          <TopologyLayer
            nodes={s.nodes}
            links={s.links}
            hops={s.hops}
            selectedId={selectedId}
            highlightRoute={routePairs}
            tracer={replay ? { ...replay, hopMs: Math.max(hopMs, 700) } : null}
            onTracerDone={() => setReplay(null)}
            showRanges={false}
            mapRef={mapRef}
            onSelect={setSelectedId}
            onToggle={(id) => meshBus.toggleNode(id)}
            onMove={(id, lat, lon) => meshBus.moveNode(id, lat, lon)}
          />
        </TacticalMapBase>

        <div className="pointer-events-none absolute left-2 top-2 space-y-1 rounded-md bg-slate-950/90 px-2.5 py-2 text-xs text-slate-300">
          <Legend color="var(--map-lora)">Łącze LoRa (bramy)</Legend>
          <Legend color="var(--map-ble)" dashed>
            Łącze telefon–telefon (Bluetooth)
          </Legend>
          <Legend color="var(--map-route)" thick>
            Trasa ostatniego zdarzenia
          </Legend>
        </div>
        {s.slowMotion && (
          <div className="pointer-events-none absolute right-2 top-2 rounded-md bg-amber-500/90 px-2 py-1 text-xs font-black text-slate-950">ZWOLNIONE TEMPO</div>
        )}
      </div>

      <aside className="flex min-h-0 flex-col gap-2 overflow-y-auto lg:w-[330px]">
        {selected && (
          <Card
            title={selected.label}
            icon={selected.type === 'CITIZEN_PHONE' ? <Smartphone size={15} /> : <Radio size={15} />}
            right={
              <button aria-label="Zamknij" onClick={() => setSelectedId(null)} className="text-slate-500 hover:text-white">
                <X size={15} />
              </button>
            }
          >
            <p className={`mb-2 text-sm font-bold ${selected.online ? 'text-emerald-400' : 'text-red-400'}`}>{selected.online ? 'Działa' : 'Awaria'}</p>
            <div className="flex flex-col gap-1.5">
              {selected.type !== 'COMMAND_CENTER' && (
                <Btn tone={selected.online ? 'danger' : 'ok'} onClick={() => meshBus.toggleNode(selected.id)}>
                  {selected.online ? <PowerOff size={14} /> : <Power size={14} />}
                  {selected.online ? 'Symuluj awarię' : 'Przywróć węzeł'}
                </Btn>
              )}
              {selected.type === 'CITIZEN_PHONE' && (
                <Btn onClick={() => sendSinglePacket(demo, selected.id)}>
                  <Send size={13} /> Wyślij stąd pojedynczą paczkę
                </Btn>
              )}
            </div>
          </Card>
        )}

        <Card
          title="Prezentacja: pojedyncza paczka"
          right={
            <button
              onClick={() => meshBus.setSlowMotion(!s.slowMotion)}
              className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-bold ${s.slowMotion ? 'bg-amber-500 text-slate-950' : 'border border-slate-700 text-slate-300'}`}
              title="Tempo przeskoków"
            >
              <Snail size={12} /> {s.slowMotion ? 'Wolno' : 'Normalnie'}
            </button>
          }
        >
          <div className="mb-2 grid grid-cols-2 gap-1 rounded-md border border-slate-800 p-0.5">
            {(
              [
                ['report', 'Zgłoszenie → Sztab'],
                ['dm', `Wiadomość → ${FRIEND_NAME}`],
              ] as const
            ).map(([k, label]) => (
              <button key={k} onClick={() => setDemo(k)} className={`min-h-8 rounded text-xs font-bold ${demo === k ? 'bg-white text-black' : 'text-slate-400 hover:text-white'}`}>
                {label}
              </button>
            ))}
          </div>
          <p className="mb-2 text-[11px] leading-snug text-slate-400">
            {demo === 'report'
              ? 'Telefon przez Bluetooth dociera do najbliższej bramy LoRa, a bramy prowadzą paczkę do Sztabu.'
              : `Bramy LoRa szukają adresatki wg jej miejsc (dom, praca) i pory dnia; na końcu krótki odcinek Bluetooth.`}{' '}
            Start: zaznaczony telefon albo Ursynów.
          </p>
          <Btn tone="primary" onClick={() => sendSinglePacket(demo, selected?.type === 'CITIZEN_PHONE' ? selected.id : FAR_PHONE_ID)}>
            <Play size={13} /> Wyślij pojedynczą paczkę
          </Btn>
        </Card>

        <TraceCard s={s} tr={tr} path={path} onReplay={path ? () => setReplay({ path, startedAt: performance.now() }) : undefined} />

        {!selected && (
          <Card title="Bramy LoRa">
            <p className="mb-2 text-xs text-slate-400">Kliknij bramę (tutaj lub na mapie), aby zasymulować awarię — paczka wybierze inną drogę.</p>
            <div className="grid grid-cols-2 gap-1.5">
              {gateways.map((g) => (
                <button
                  key={g.id}
                  onClick={() => meshBus.toggleNode(g.id)}
                  className={`min-h-9 truncate rounded-md px-2 text-xs font-bold ${g.online ? 'border border-slate-700 text-slate-200 hover:border-slate-500' : 'bg-red-600 text-white'}`}
                >
                  {g.label.replace(/^LoRa /, '')}
                </button>
              ))}
            </div>
            {offline > 0 && (
              <div className="mt-1.5 flex">
                <Btn onClick={restoreAllNodes}>
                  <Power size={13} /> Napraw wszystkie ({offline})
                </Btn>
              </div>
            )}
          </Card>
        )}

        <Card title="Zdarzenia">
          <div className="max-h-60 space-y-0.5 overflow-y-auto text-xs">
            {s.log.length === 0 && <div className="text-slate-600">— brak —</div>}
            {s.log.slice(0, 30).map((e) => (
              <div key={e.id} className={e.level === 'crit' ? 'text-red-400' : e.level === 'warn' ? 'text-amber-400' : e.level === 'ok' ? 'text-emerald-400' : 'text-slate-400'}>
                <span className="text-slate-600">{clock(e.t)}</span> {e.text}
              </div>
            ))}
          </div>
        </Card>
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------------ przebieg zdarzenia */

function TraceCard({ s, tr, path, onReplay }: { s: MeshState; tr: PacketTrace | null; path: string[] | null; onReplay?: () => void }) {
  const [, force] = useState(0);
  // Odświeżanie co sekundę, żeby „w drodze…” zmieniło się w „nie dotarło”.
  useEffect(() => {
    if (!tr || tr.targetReachedAt) return;
    const t = window.setInterval(() => force((x) => x + 1), 1000);
    return () => window.clearInterval(t);
  }, [tr]);

  if (!tr) {
    return (
      <Card title="Przebieg ostatniego zdarzenia">
        <p className="text-xs text-slate-400">Wyślij pojedynczą paczkę albo coś z aplikacji — tutaj zobaczysz krok po kroku, jak wiadomość przeszła przez sieć.</p>
      </Card>
    );
  }

  const total = s.nodes.length - 1;
  const isAlert = tr.type === MsgType.GLOBAL_ALERT || tr.type === MsgType.RESOURCE_UPDATE;
  let accepted = 0;
  let rejected = 0;
  if (isAlert) {
    for (const [nodeId, list] of Object.entries(s.deliveries)) {
      if (nodeId === tr.originNodeId) continue;
      const d = list.find((x) => x.frame.packet.packetId === tr.packetId);
      if (!d) continue;
      if (d.verified) accepted++;
      else rejected++;
    }
  }
  const lastActivity = tr.lastArrivalAt ?? tr.startedAt;
  const stalled = !tr.targetReachedAt && Date.now() - lastActivity > 4000;
  const targetName = tr.targetNodeId ? (tr.targetNodeId === COMMAND_CENTER_ID ? 'Sztabu' : labelOf(tr.targetNodeId)) : null;
  const secs = tr.targetReachedAt ? ((tr.targetReachedAt - tr.startedAt) / 1000).toFixed(1).replace('.', ',') : null;

  return (
    <Card title="Przebieg ostatniego zdarzenia" right={<span className="text-[11px] text-slate-500">{clock(tr.startedAt)}</span>}>
      <div className="space-y-2 text-xs">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <span>{tr.attack ? '🚨' : TYPE_ICON[tr.type]}</span>
          {tr.attack ? 'Fałszywy alert (atak)' : TYPE_TITLE[tr.type]}
        </div>
        <Row k="Nadawca">{labelOf(tr.originNodeId)}</Row>
        {tr.via === 'nearby' ? (
          <Row k="Adresat">tuż obok nadawcy — bez szukania po miejscach</Row>
        ) : tr.via === 'lastSeen' ? (
          <Row k="Adresat">poza swoimi miejscami — ostatnia pozycja zgłoszona sieci</Row>
        ) : (
          tr.place && (
            <Row k="Szukana w">
              {PLACE_LABEL[tr.place.kind]} — {tr.place.label}
            </Row>
          )
        )}
        <Row k="Rozmiar">{tr.frameBytes} B (ramka binarna, max 255 B)</Row>

        {targetName && (
          <div>
            <div className="mb-1 text-slate-400">
              Droga do: <span className="font-bold text-slate-200">{targetName}</span>
            </div>
            {path ? (
              <ol className="space-y-0.5 border-l border-slate-700 pl-2.5">
                {path.map((id, i) => (
                  <li key={id} className="text-slate-200">
                    {i > 0 && <span className="mr-1 text-[10px] font-bold text-slate-500">↳ {linkLabel(s, path[i - 1], id)}:</span>}
                    {labelOf(id)}
                  </li>
                ))}
              </ol>
            ) : tr.waitingAt ? (
              <p className="font-bold text-amber-400">
                Adresata nie ma w pobliżu jego miejsc — wiadomość czeka w: {labelOf(tr.waitingAt)} i zostanie doręczona, gdy się pojawi.
              </p>
            ) : stalled ? (
              <p className="font-bold text-amber-400">Jeszcze nie dotarło — brak drogi do bramy. Telefon przechowa wiadomość i spróbuje, gdy sieć się zmieni.</p>
            ) : (
              <p className="text-slate-400">W drodze…</p>
            )}
            {secs && (
              <p className={`mt-1 font-bold ${tr.attack ? 'text-amber-400' : 'text-emerald-400'}`}>
                Dotarło w {secs} s · {tr.targetHops} {tr.targetHops === 1 ? 'przeskok' : tr.targetHops && tr.targetHops < 5 ? 'przeskoki' : 'przeskoków'}
              </p>
            )}
          </div>
        )}

        {tr.broadcast ? (
          <>
            <Row k="Zasięg">
              {tr.reached} z {total} urządzeń
            </Row>
            <Row k="Odrzucone kopie">{tr.duplicates} (każdy węzeł przekazuje alert tylko raz)</Row>
          </>
        ) : (
          <Row k="Nadawań">{tr.reached} (tylko węzły na trasie, reszta sieci milczy)</Row>
        )}

        {isAlert && (accepted > 0 || rejected > 0) && (
          <div className={`rounded-md px-2 py-1.5 font-bold ${rejected > 0 && accepted === 0 ? 'bg-red-950 text-red-300' : 'bg-emerald-950 text-emerald-300'}`}>
            Sprawdzenie podpisu: {accepted} przyjęło · {rejected} odrzuciło
            {tr.attack && rejected > 0 && accepted === 0 && <div className="mt-0.5 font-normal">Żaden telefon nie pokazał tego alertu.</div>}
          </div>
        )}

        {onReplay && (
          <button onClick={onReplay} className="flex min-h-8 w-full items-center justify-center gap-1.5 rounded-md border border-slate-700 text-xs font-bold text-slate-200 hover:border-slate-500">
            <Play size={12} /> Pokaż drogę jednej paczki
          </button>
        )}

        <HowItWorks tr={tr} />
      </div>
    </Card>
  );
}

function linkLabel(s: MeshState, a: string, b: string) {
  const l = s.links.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
  return l?.type === 'BLE_P2P' ? 'Bluetooth' : 'LoRa';
}

const HOW: Record<'report' | 'dm' | 'alert' | 'attack' | 'resource', string[]> = {
  report: [
    'Telefon zapisuje zgłoszenie w ok. 50 bajtach (rodzaj, miejsce, czas, krótka notatka).',
    'Bluetooth służy tylko do szybkiego dotarcia do najbliższej bramy LoRa — najmniej przeskoków przez sąsiednie telefony.',
    'Dalej paczkę niosą bramy LoRa (zasięg kilku km), najkrótszą drogą do Sztabu.',
    'Nadają tylko węzły na trasie — reszta sieci nie jest zajmowana.',
    'Gdy brama padnie, trasa jest liczona od nowa; gdy w ogóle nie ma drogi, telefon trzyma paczkę (Store & Forward).',
  ],
  dm: [
    'Treść jest szyfrowana kluczem znajomego — przekaźniki widzą tylko szyfrogram.',
    'Bluetooth: tylko do najbliższej bramy LoRa.',
    'Bramy LoRa wiozą paczkę w okolice miejsca, w którym adresat najpewniej teraz jest: w dni robocze 8–16 szkoła/praca, poza tym dom (adresy podaje każdy użytkownik).',
    'Brama docelowa szuka adresata w swoim zasięgu i kilka przeskoków Bluetooth dalej.',
    'Nie ma go tam → następne miejsce. Nie ma nigdzie → wiadomość czeka w bramie i trafi do niego, gdy się pojawi.',
  ],
  alert: [
    'Sztab podpisuje alert swoim kluczem prywatnym (podpis 64 B w paczce).',
    'Alert to jedyna wiadomość rozgłaszana do wszystkich: bramy LoRa, a od nich telefony w okolicy.',
    'Każdy telefon sprawdza podpis kluczem publicznym Sztabu wbudowanym w aplikację. Tylko poprawny alert pokazuje baner.',
  ],
  attack: [
    'Zwykły telefon wysyła alert „EWAKUACJA” i wpisuje się jako Sztab.',
    'Nie ma klucza prywatnego Sztabu, więc podpis nie pasuje — każdy telefon odrzuca taki alert.',
  ],
  resource: ['Sztab wysyła podpisaną zmianę stanu zasobu (np. punkt wody pusty).', 'Telefony sprawdzają podpis i aktualizują mapę.'],
};

function HowItWorks({ tr }: { tr: PacketTrace }) {
  const [open, setOpen] = useState(false);
  const key = tr.attack
    ? 'attack'
    : tr.type === MsgType.GLOBAL_ALERT
      ? 'alert'
      : tr.type === MsgType.P2P_DM
        ? 'dm'
        : tr.type === MsgType.RESOURCE_UPDATE
          ? 'resource'
          : 'report';
  return (
    <div className="rounded-md border border-slate-800">
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between px-2 py-1.5 text-xs font-bold text-cyan-300">
        Jak to działa pod spodem?
        <ChevronDown size={14} className={open ? 'rotate-180' : ''} />
      </button>
      {open && (
        <ol className="list-decimal space-y-1 px-2 pb-2 pl-6 text-slate-300">
          {HOW[key].map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ drobne komponenty */

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <span className="w-24 shrink-0 text-slate-500">{k}</span>
      <span className="text-slate-200">{children}</span>
    </div>
  );
}

function Card({ title, icon, right, children }: { title: string; icon?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-800 bg-slate-950 p-3">
      <header className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-1.5 truncate text-sm font-black text-white">
          {icon}
          {title}
        </h3>
        {right}
      </header>
      {children}
    </section>
  );
}

function Btn({ onClick, children, tone, disabled }: { onClick(): void; children: React.ReactNode; tone?: 'danger' | 'ok' | 'primary'; disabled?: boolean }) {
  const c =
    tone === 'danger'
      ? 'bg-red-600 text-white hover:bg-red-500'
      : tone === 'ok'
        ? 'bg-emerald-600 text-white hover:bg-emerald-500'
        : tone === 'primary'
          ? 'w-full bg-cyan-500 text-slate-950 hover:bg-cyan-400'
          : 'border border-slate-700 text-slate-200 hover:border-slate-500';
  return (
    <button onClick={onClick} disabled={disabled} className={`flex min-h-9 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-bold disabled:opacity-60 ${c}`}>
      {children}
    </button>
  );
}

function Legend({ color, dashed, thick, children }: { color: string; dashed?: boolean; thick?: boolean; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <svg width="24" height="6" aria-hidden>
        <line x1="0" y1="3" x2="24" y2="3" stroke={color} strokeWidth={thick ? 3.5 : 2} strokeDasharray={dashed ? '5 4' : undefined} />
      </svg>
      {children}
    </div>
  );
}
