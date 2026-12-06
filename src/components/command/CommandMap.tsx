// Mapa sytuacyjna Sztabu: zgłoszenia (klastry), wydane strefy alertów, zasoby miejskie
// i celownik wskazujący miejsce alertu (klik w dowolne miejsce mapy).

import { metersToUnits, project } from '../visualizer/geo';
import { HAZARD_EMOJI, hazardLabel } from '../visualizer/labels';
import { TacticalMapBase, useMarkerScale } from '../visualizer/TacticalMapBase';
import { command, useCommand } from './commandStore';
import { RESOURCE_ICON, STATUS_STYLE } from './resources';
import { CONFIDENCE_STYLE, type HazardCluster } from './triageEngine';

export function CommandMap({ clusters, className }: { clusters: HazardCluster[]; className?: string }) {
  return (
    <TacticalMapBase className={className} dim onMapClick={(lat, lon) => command.setAlertTarget(lat, lon)}>
      <Layers clusters={clusters} />
    </TacticalMapBase>
  );
}

function Layers({ clusters }: { clusters: HazardCluster[] }) {
  const { resources, alerts, alertTarget, selectedClusterId, decisions } = useCommand((s) => s);
  const k = useMarkerScale();
  const t = project(alertTarget.lat, alertTarget.lon);

  return (
    <>
      {/* wydane strefy alertów */}
      {alerts.slice(0, 12).map((a) => {
        const { x, y } = project(a.lat, a.lon);
        return (
          <circle
            key={a.packetId}
            cx={x}
            cy={y}
            r={metersToUnits(a.radiusM)}
            fill="#ef4444"
            fillOpacity={0.16}
            stroke="#ef4444"
            strokeWidth={2 * k}
            pointerEvents="none"
          />
        );
      })}

      {/* zasoby miejskie */}
      {resources.map((r) => {
        const { x, y } = project(r.lat, r.lon);
        return (
          <g key={r.id} transform={`translate(${x},${y}) scale(${k})`}>
            <title>{`${r.name} — ${STATUS_STYLE[r.status].label}`}</title>
            <circle r={10} fill="var(--map-bg)" stroke={STATUS_STYLE[r.status].dot} strokeWidth={2.5} />
            <text y={4} textAnchor="middle" fontSize={11}>
              {RESOURCE_ICON[r.code]}
            </text>
          </g>
        );
      })}

      {/* zgłoszenia obywateli (klastry) */}
      {clusters.map((c) => {
        const { x, y } = project(c.lat, c.lon);
        if (decisions[c.id] === 'REJECTED') return null;
        const style = CONFIDENCE_STYLE[c.confidence];
        const sel = selectedClusterId === c.id;
        return (
          <g key={c.id}>
            <circle cx={x} cy={y} r={metersToUnits(Math.max(250, c.spreadM))} fill={style.color} fillOpacity={0.14} stroke={style.color} strokeWidth={(sel ? 3 : 1.5) * k} pointerEvents="none" />
            <g
              transform={`translate(${x},${y}) scale(${k})`}
              style={{ cursor: 'pointer' }}
              onClick={(e) => {
                e.stopPropagation();
                command.selectCluster(c.id);
              }}
            >
              <title>{`${hazardLabel(c.code)} — ${style.label} (${c.uniqueSenders.length} os.)`}</title>
              {sel && <circle r={19} fill="none" stroke="var(--color-white)" strokeWidth={2} />}
              <circle r={14} fill="var(--map-bg)" stroke={style.color} strokeWidth={3} />
              <text y={5} textAnchor="middle" fontSize={14}>
                {HAZARD_EMOJI[c.code]}
              </text>
              <g transform="translate(13,-13)">
                <circle r={8} fill={style.color} />
                <text y={3.5} textAnchor="middle" fontSize={10} fontWeight={800} fill="#000">
                  {c.uniqueSenders.length}
                </text>
              </g>
            </g>
          </g>
        );
      })}

      {/* celownik alertu */}
      <g transform={`translate(${t.x},${t.y}) scale(${k})`} pointerEvents="none" stroke="#ef4444" strokeWidth={2}>
        <circle r={14} fill="none" strokeDasharray="4 3" />
        <path d="M-22,0 L-8,0 M8,0 L22,0 M0,-22 L0,-8 M0,8 L0,22" />
      </g>
    </>
  );
}
