import { useState } from 'react';
import { Megaphone, ShieldCheck } from 'lucide-react';
import { HazardCode, MsgType } from '../../shared/contracts';
import { MAX_PAYLOAD_LEN } from '../../shared/protocolLimits';
import { utf8Length } from '../visualizer/frameCodec';

const MAX_ALERT_BYTES = MAX_PAYLOAD_LEN[MsgType.GLOBAL_ALERT];
import { clock, HAZARD_EMOJI, HAZARD_LABEL } from '../visualizer/labels';
import { useMesh } from '../visualizer/meshBus';
import { command, type IssuedAlert, useCommand } from './commandStore';

const TEMPLATES: Array<{ label: string; code: HazardCode; text: string; lat: number; lon: number; r: number }> = [
  {
    label: 'Ewakuacja — zalanie',
    code: HazardCode.FLOOD,
    text: 'EWAKUACJA: Zalanie ul. Czerniakowskiej. Kieruj się do punktu wody: Szkoła Podstawowa nr 12.',
    lat: 52.2162,
    lon: 21.0438,
    r: 600,
  },
  {
    label: 'Brak prądu',
    code: HazardCode.POWER_OUTAGE,
    text: 'AWARIA SIECI: Praga-Płn bez prądu do odwołania. Ładowanie telefonów: Szpital Praski (agregat).',
    lat: 52.2522,
    lon: 21.0415,
    r: 1200,
  },
  {
    label: 'Pożar',
    code: HazardCode.FIRE,
    text: 'POŻAR / ZADYMIENIE: Wola, rejon Młynarskiej. Zamknij okna, nie zbliżaj się. Służby na miejscu.',
    lat: 52.2392,
    lon: 20.9472,
    r: 800,
  },
];

export function AlertBroadcaster() {
  const target = useCommand((s) => s.alertTarget);
  const alerts = useCommand((s) => s.alerts);
  const [code, setCode] = useState<HazardCode>(HazardCode.FLOOD);
  const [text, setText] = useState(TEMPLATES[0].text);
  const [radius, setRadius] = useState(600);
  const bytes = utf8Length(text);
  const over = bytes > MAX_ALERT_BYTES;

  const apply = (i: number) => {
    const t = TEMPLATES[i];
    setCode(t.code);
    setText(t.text);
    setRadius(t.r);
    command.setAlertTarget(t.lat, t.lon);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {TEMPLATES.map((t, i) => (
          <button key={t.label} onClick={() => apply(i)} className="rounded-full border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-400 hover:text-white">
            {HAZARD_EMOJI[t.code]} {t.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-5 gap-1">
        {(Object.keys(HAZARD_LABEL) as unknown as HazardCode[]).map((k) => {
          const c = Number(k) as HazardCode;
          return (
            <button
              key={c}
              title={HAZARD_LABEL[c]}
              aria-label={HAZARD_LABEL[c]}
              onClick={() => setCode(c)}
              className={`min-h-11 rounded-md text-lg ${code === c ? 'bg-red-600 ring-2 ring-red-300' : 'bg-slate-900 hover:bg-slate-800'}`}
            >
              {HAZARD_EMOJI[c]}
            </button>
          );
        })}
      </div>

      <div>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          className={`w-full resize-none rounded-md border bg-black p-2.5 text-sm text-white outline-none focus:border-slate-400 ${over ? 'border-red-500' : 'border-slate-700'}`}
        />
        <div className={`text-right text-xs ${over ? 'font-bold text-red-400' : 'text-slate-500'}`}>
          {over ? 'Za długi tekst · ' : ''}
          {bytes}/{MAX_ALERT_BYTES}
        </div>
      </div>

      <label className="block text-xs text-slate-400">
        Promień strefy: <b className="text-slate-200">{radius} m</b>
        <input type="range" min={250} max={2500} step={50} value={radius} onChange={(e) => setRadius(Number(e.target.value))} className="mt-1 w-full accent-red-500" />
      </label>

      <button
        disabled={!text.trim() || over}
        onClick={() => command.broadcastAlert({ text, code, lat: target.lat, lon: target.lon, radiusM: radius })}
        className="flex min-h-13 w-full items-center justify-center gap-2 rounded-lg bg-red-600 py-3 text-sm font-black text-white hover:bg-red-500 disabled:opacity-40"
      >
        <Megaphone size={18} /> Wyślij alert do mieszkańców
      </button>
      <p className="flex items-start gap-1.5 text-xs text-slate-500">
        <ShieldCheck size={14} className="mt-px shrink-0" />
        Alert jest podpisany kluczem Sztabu — telefony odrzucą każdy podrobiony komunikat.
      </p>

      {alerts.length > 0 && (
        <div className="space-y-1.5 border-t border-slate-800 pt-3">
          <div className="text-xs font-bold text-slate-400">Wysłane alerty</div>
          {alerts.slice(0, 5).map((a) => (
            <IssuedAlertRow key={a.packetId} a={a} />
          ))}
        </div>
      )}
    </div>
  );
}

function IssuedAlertRow({ a }: { a: IssuedAlert }) {
  const coverage = useMesh((s) => {
    const online = s.nodes.filter((n) => n.online);
    const reached = online.filter((n) => (s.deliveries[n.id] ?? []).some((d) => d.frame.packet.packetId === a.packetId));
    return `${reached.length}/${online.length}`;
  });
  return (
    <div className="rounded-md border border-slate-800 px-2.5 py-1.5">
      <div className="truncate text-xs text-slate-200">
        {HAZARD_EMOJI[a.code]} {a.text}
      </div>
      <div className="mt-0.5 flex justify-between text-[11px] text-slate-500">
        <span>{clock(a.issuedAt)}</span>
        <span>dotarł do {coverage} urządzeń</span>
      </div>
    </div>
  );
}
