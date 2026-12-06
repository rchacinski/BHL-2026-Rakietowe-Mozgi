// Sztab Kryzysowy: lista zgłoszeń (triage) · mapa sytuacyjna · wysyłanie alertu do mieszkańców.

import { useMemo } from 'react';
import { Info, Megaphone } from 'lucide-react';
import { MsgType } from '../../shared/contracts';
import { COMMAND_CENTER_ID } from '../visualizer/demoTopology';
import { useMesh } from '../visualizer/meshBus';
import { AlertBroadcaster } from './AlertBroadcaster';
import { CommandMap } from './CommandMap';
import { useCommand } from './commandStore';
import { TriagePanel } from './TriagePanel';
import { CLUSTER_RADIUS_M, CLUSTER_WINDOW_S, clusterReports } from './triageEngine';

const CONFIDENCE_HELP =
  `Jak oceniamy zgłoszenia: zgłoszenia tego samego typu w promieniu ${CLUSTER_RADIUS_M} m ` +
  `i w ciągu ${CLUSTER_WINDOW_S / 60} min łączymy w jedno zdarzenie. Liczymy RÓŻNE osoby ` +
  `(unikalne klucze telefonów), nie liczbę wiadomości:\n` +
  `• 1 osoba → niepotwierdzone\n• 2 osoby → prawdopodobne\n• 3+ osób → potwierdzone\n` +
  `Wiele zgłoszeń z jednego telefonu nie podnosi oceny.`;

export default function CommandCenterView() {
  const ccInbox = useMesh((s) => s.ccInbox);
  const decisions = useCommand((s) => s.decisions);

  const reports = useMemo(
    () =>
      ccInbox
        .filter((d) => d.frame.packet.type === MsgType.HAZARD_REPORT && d.frame.packet.senderId !== COMMAND_CENTER_ID)
        .map((d) => ({ packet: d.frame.packet, receivedAt: d.receivedAt, hopCount: d.hopCount })),
    [ccInbox],
  );
  const clusters = useMemo(() => clusterReports(reports), [reports]);
  const pending = clusters.filter((c) => !decisions[c.id]).length;

  return (
    <div className="grid h-full min-h-0 grid-cols-1 gap-2 lg:grid-cols-[300px_minmax(0,1fr)_340px]">
      <section className="flex min-h-0 flex-col rounded-lg border border-slate-800 bg-slate-950">
        <header className="flex items-center justify-between border-b border-slate-800 px-3 py-2.5">
          <h2 className="text-sm font-black text-white">
            Zgłoszenia {pending > 0 && <span className="ml-1 rounded-full bg-amber-500 px-2 py-0.5 text-xs text-black">{pending}</span>}
          </h2>
          <span title={CONFIDENCE_HELP} className="cursor-help text-slate-500 hover:text-slate-200" aria-label={CONFIDENCE_HELP}>
            <Info size={16} />
          </span>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <TriagePanel clusters={clusters} />
        </div>
      </section>

      <section className="relative min-h-[380px] overflow-hidden rounded-lg border border-slate-800">
        <CommandMap clusters={clusters} className="h-full w-full" />
        <div className="pointer-events-none absolute left-2 top-2 rounded-md bg-slate-950/85 px-2.5 py-1 text-xs text-slate-300">Kliknij mapę, aby wskazać miejsce alertu</div>
      </section>

      <section className="flex min-h-0 flex-col rounded-lg border border-slate-800 bg-slate-950">
        <header className="flex items-center gap-2 border-b border-slate-800 px-3 py-2.5">
          <Megaphone size={16} className="text-red-400" />
          <h2 className="text-sm font-black text-white">Alert dla mieszkańców</h2>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <AlertBroadcaster />
        </div>
      </section>
    </div>
  );
}
