import { useState } from 'react';
import { Check, ChevronDown, RotateCcw, X } from 'lucide-react';
import { clock, HAZARD_EMOJI, hazardLabel } from '../visualizer/labels';
import { command, useCommand } from './commandStore';
import { CONFIDENCE_STYLE, type HazardCluster } from './triageEngine';

export function TriagePanel({ clusters }: { clusters: HazardCluster[] }) {
  const { decisions, selectedClusterId } = useCommand((s) => s);
  const [showRejected, setShowRejected] = useState(false);
  const active = clusters.filter((c) => decisions[c.id] !== 'REJECTED');
  const rejected = clusters.filter((c) => decisions[c.id] === 'REJECTED');

  return (
    <div className="space-y-1.5">
      {active.length === 0 && <div className="p-6 text-center text-sm text-slate-500">Brak zgłoszeń.</div>}
      {active.map((c) => (
        <ClusterCard key={c.id} c={c} decision={decisions[c.id]} selected={selectedClusterId === c.id} />
      ))}
      {rejected.length > 0 && (
        <button className="flex w-full items-center gap-1 px-1 pt-1 text-xs text-slate-500 hover:text-slate-300" onClick={() => setShowRejected((v) => !v)}>
          <ChevronDown size={14} className={showRejected ? 'rotate-180' : ''} />
          Odrzucone ({rejected.length})
        </button>
      )}
      {showRejected && rejected.map((c) => <ClusterCard key={c.id} c={c} decision="REJECTED" selected={false} />)}
    </div>
  );
}

const people = (n: number) => (n === 1 ? '1 osoba' : n < 5 ? `${n} osoby` : `${n} osób`);

function ClusterCard({ c, decision, selected }: { c: HazardCluster; decision?: 'BROADCAST' | 'REJECTED'; selected: boolean }) {
  const style = CONFIDENCE_STYLE[c.confidence];
  const spam = c.reports.length >= 3 && c.uniqueSenders.length === 1;
  return (
    <article
      onClick={() => command.selectCluster(c.id)}
      className={`cursor-pointer rounded-md border px-2.5 py-2 ${selected ? 'border-slate-400 bg-slate-900' : 'border-slate-800 hover:border-slate-600'} ${decision === 'REJECTED' ? 'opacity-50' : ''}`}
      style={{ borderLeft: `4px solid ${style.color}` }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-sm font-bold text-white">
          <span>{HAZARD_EMOJI[c.code]}</span>
          <span className="truncate">{hazardLabel(c.code)}</span>
        </div>
        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold ${style.bg}`}>{style.label}</span>
      </div>

      <div className="mt-0.5 text-xs text-slate-400">
        {people(c.uniqueSenders.length)} · {clock(c.lastTs * 1000)}
        {spam && <span className="text-amber-400"> · wiele zgłoszeń z 1 telefonu</span>}
      </div>
      {c.notes[0] && <div className="mt-0.5 truncate text-xs text-slate-300">„{c.notes[0]}”</div>}

      <div className="mt-1.5 flex gap-1.5" onClick={(e) => e.stopPropagation()}>
        {decision ? (
          <>
            <span className={`flex min-h-8 flex-1 items-center justify-center rounded text-xs font-bold ${decision === 'BROADCAST' ? 'text-emerald-400' : 'text-slate-400'}`}>
              {decision === 'BROADCAST' ? '✓ Alert wysłany' : 'Odrzucone'}
            </span>
            <button title="Cofnij decyzję" className="min-h-8 rounded border border-slate-700 px-2 text-slate-400 hover:text-white" onClick={() => command.undoDecision(c.id)}>
              <RotateCcw size={13} />
            </button>
          </>
        ) : (
          <>
            <button className="flex min-h-8 flex-1 items-center justify-center gap-1 rounded bg-red-600 px-2 text-xs font-bold text-white hover:bg-red-500" onClick={() => command.approveCluster(c)}>
              <Check size={14} /> Wyślij alert
            </button>
            <button className="flex min-h-8 items-center justify-center gap-1 rounded border border-slate-700 px-2 text-xs font-bold text-slate-300 hover:bg-slate-900" onClick={() => command.rejectCluster(c)}>
              <X size={14} /> Odrzuć
            </button>
          </>
        )}
      </div>
    </article>
  );
}
