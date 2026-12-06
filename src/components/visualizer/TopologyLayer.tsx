// Nodes, radio links and animated packet hops, drawn inside <TacticalMapBase>.

import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import type { MeshNode } from '../../shared/contracts';
import { LINK_RULES } from './demoTopology';
import { metersToUnits, project } from './geo';
import { PRIORITY_COLOR } from './labels';
import type { MeshLink, VisualHop } from './meshBus';
import { type TacticalMapHandle, useMarkerScale } from './TacticalMapBase';

interface Props {
  nodes: MeshNode[];
  links: MeshLink[];
  hops: VisualHop[];
  selectedId: string | null;
  highlightRoute?: Array<[string, string]>;
  /** Jedna kropka przechodząca wskazaną trasą (powtórka drogi paczki). */
  tracer?: { path: string[]; startedAt: number; hopMs: number } | null;
  onTracerDone?(): void;
  showRanges: boolean;
  mapRef: RefObject<TacticalMapHandle | null>;
  onSelect(id: string | null): void;
  onToggle(id: string): void;
  onMove(id: string, lat: number, lon: number): void;
}

/** Re-render every animation frame while there are hops in flight. */
function useAnimationClock(active: boolean): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const loop = () => {
      setNow(performance.now());
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active]);
  return now;
}

export function TopologyLayer(p: Props) {
  const byId = useMemo(() => new Map(p.nodes.map((n) => [n.id, n])), [p.nodes]);
  const now = useAnimationClock(p.hops.length > 0 || !!p.tracer);
  const tracerEnd = p.tracer ? p.tracer.startedAt + (p.tracer.path.length - 1) * p.tracer.hopMs + 1200 : 0;
  const { onTracerDone } = p;
  useEffect(() => {
    if (p.tracer && now > tracerEnd) onTracerDone?.();
  }, [now, tracerEnd, p.tracer, onTracerDone]);
  const k = useMarkerScale();
  const drag = useRef<{ id: string; startX: number; startY: number; moved: boolean } | null>(null);

  const routeSet = useMemo(() => {
    const s = new Set<string>();
    for (const [a, b] of p.highlightRoute ?? []) s.add(`${a}|${b}`).add(`${b}|${a}`);
    return s;
  }, [p.highlightRoute]);

  const onPointerDown = (e: React.PointerEvent, n: MeshNode) => {
    e.stopPropagation();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { id: n.id, startX: e.clientX, startY: e.clientY, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const node = byId.get(d.id);
    if (!node || node.type !== 'CITIZEN_PHONE') return; // only phones are mobile
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 5) return;
    d.moved = true;
    const ll = p.mapRef.current?.toLatLon(e.clientX, e.clientY);
    if (ll) p.onMove(d.id, ll.lat, ll.lon);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    e.stopPropagation();
    if (d.moved) return;
    const node = byId.get(d.id);
    p.onSelect(d.id);
    if (node?.type === 'LORA_GATEWAY') p.onToggle(d.id); // one-click Kill Switch for the jury
  };

  // Arrival flashes: hops that just landed on a node.
  const arrivals = p.hops.filter((h) => {
    const t = (now - h.startedAt) / h.durationMs;
    return t >= 1 && t < 1.8;
  });

  return (
    <g onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
      {/* coverage rings */}
      {p.showRanges &&
        p.nodes
          .filter((n) => n.type !== 'CITIZEN_PHONE' && n.online)
          .map((n) => {
            const { x, y } = project(n.lat, n.lon);
            return (
              <g key={`rng-${n.id}`} pointerEvents="none">
                <circle cx={x} cy={y} r={metersToUnits(LINK_RULES.phoneToGateway)} fill="#f59e0b" fillOpacity={0.04} stroke="#f59e0b" strokeOpacity={0.25} strokeDasharray="4 6" />
              </g>
            );
          })}

      {/* links */}
      <g pointerEvents="none">
        {p.links.map((l) => {
          const a = byId.get(l.a);
          const b = byId.get(l.b);
          if (!a || !b) return null;
          const pa = project(a.lat, a.lon);
          const pb = project(b.lat, b.lon);
          const onRoute = routeSet.has(`${l.a}|${l.b}`);
          const backbone = a.type !== 'CITIZEN_PHONE' && b.type !== 'CITIZEN_PHONE';
          return (
            <line
              key={`${l.a}|${l.b}`}
              x1={pa.x}
              y1={pa.y}
              x2={pb.x}
              y2={pb.y}
              stroke={onRoute ? 'var(--map-route)' : l.type === 'BLE_P2P' ? 'var(--map-ble)' : 'var(--map-lora)'}
              strokeWidth={(onRoute ? 4 : backbone ? 2.6 : l.type === 'BLE_P2P' ? 1.2 : 0.9) * k}
              strokeOpacity={onRoute ? 0.95 : l.type === 'BLE_P2P' ? 0.45 : backbone ? 0.75 : 0.13}
              strokeDasharray={l.type === 'BLE_P2P' ? `${5 * k} ${4 * k}` : undefined}
            />
          );
        })}
      </g>

      {/* arrival flashes */}
      <g pointerEvents="none">
        {arrivals.map((h) => {
          const n = byId.get(h.toNodeId);
          if (!n) return null;
          const { x, y } = project(n.lat, n.lon);
          const t = (now - h.startedAt) / h.durationMs - 1; // 0..0.8
          if (h.duplicate) {
            return (
              <g key={`a${h.key}`} opacity={1 - t / 0.8} transform={`translate(${x},${y}) scale(${k}) translate(${-x},${-y})`}>
                <path d={`M${x + 7},${y - 15} l6,6 m0,-6 l-6,6`} stroke="#f87171" strokeWidth={2} />
              </g>
            );
          }
          return (
            <circle key={`a${h.key}`} cx={x} cy={y} r={(8 + t * 30) * k} fill="none" stroke={PRIORITY_COLOR[h.priority]} strokeWidth={2 * k} opacity={1 - t / 0.8} />
          );
        })}
      </g>

      {/* nodes */}
      {p.nodes.map((n) => {
        const { x, y } = project(n.lat, n.lon);
        const selected = p.selectedId === n.id;
        return (
          <g
            key={n.id}
            transform={`translate(${x},${y}) scale(${k})`}
            style={{ cursor: n.type === 'CITIZEN_PHONE' ? 'grab' : n.type === 'LORA_GATEWAY' ? 'pointer' : 'default' }}
            onPointerDown={(e) => onPointerDown(e, n)}
            onClick={(e) => e.stopPropagation()}
          >
            <title>{n.label}</title>
            {selected && <circle r={22} fill="none" stroke="var(--map-route)" strokeWidth={1.5} strokeDasharray="3 3" />}
            {n.type === 'COMMAND_CENTER' && (
              <>
                <circle r={20} fill="#ef4444" fillOpacity={0.12} />
                <rect x={-11} y={-11} width={22} height={22} transform="rotate(45)" fill="var(--map-bg)" stroke="#ef4444" strokeWidth={2.5} />
                <text y={4.5} textAnchor="middle" fontSize={12} fontWeight={800} fill="#ef4444" fontFamily="monospace">
                  CC
                </text>
                <text y={-26} textAnchor="middle" fontSize={12} fill="var(--app-fg)" fontFamily="ui-sans-serif, system-ui, sans-serif" fontWeight={800} stroke="var(--map-bg)" strokeWidth={3} paintOrder="stroke">
                  SZTAB
                </text>
              </>
            )}
            {n.type === 'LORA_GATEWAY' && (
              <>
                <path d="M0,-13 L12,9 L-12,9 Z" fill="var(--map-bg)" stroke={n.online ? 'var(--map-lora)' : '#ef4444'} strokeWidth={2.5} />
                {n.online ? (
                  <circle r={2.5} cy={1} fill="#fbbf24" filter="url(#omninode-glow)" />
                ) : (
                  <path d="M-7,-5 L7,7 M7,-5 L-7,7" stroke="#ef4444" strokeWidth={2.5} />
                )}
                <text y={24} textAnchor="middle" fontSize={11} fontFamily="ui-sans-serif, system-ui, sans-serif" fontWeight={700} fill={n.online ? 'var(--map-lora)' : '#ef4444'} stroke="var(--map-bg)" strokeWidth={3} paintOrder="stroke">
                  {n.label.replace(/^LoRa /, '').replace(/ \(.*\)$/, '')}
                  {!n.online && ' · awaria'}
                </text>
              </>
            )}
            {n.type === 'CITIZEN_PHONE' && (
              <>
                <rect x={-3.5} y={-5.5} width={7} height={11} rx={1.5} fill="var(--map-bg)" stroke={n.online ? 'var(--map-ble)' : '#ef4444'} strokeWidth={1.8} />
                {selected && (
                  <text y={-13} textAnchor="middle" fontSize={11} fill="var(--app-fg)" fontFamily="ui-sans-serif, system-ui, sans-serif" fontWeight={700} stroke="var(--map-bg)" strokeWidth={3} paintOrder="stroke">
                    {n.label.replace(/^Telefon · /, '')}
                  </text>
                )}
              </>
            )}
          </g>
        );
      })}

      {/* packets in flight */}
      <g pointerEvents="none">
        {p.hops.map((h, _i, all) => {
          const t = (now - h.startedAt) / h.durationMs;
          if (t < 0 || t > 1) return null;
          const a = byId.get(h.fromNodeId);
          const b = byId.get(h.toNodeId);
          if (!a || !b) return null;
          const pa = project(a.lat, a.lon);
          const pb = project(b.lat, b.lon);
          const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
          const x = pa.x + (pb.x - pa.x) * e;
          const y = pa.y + (pb.y - pa.y) * e;
          const c = PRIORITY_COLOR[h.priority];
          return (
            <g key={h.key} transform={`translate(${x},${y}) scale(${k})`} opacity={h.duplicate ? 0.45 : 1}>
              {/* poświata tylko przy małym ruchu — przy setkach paczek filtr SVG spowalnia mapę */}
              <circle r={h.priority === 0 ? 7 : 5} fill={c} filter={all.length < 40 ? 'url(#omninode-glow)' : undefined} />
            </g>
          );
        })}
      </g>

      {/* powtórka: jedna paczka idzie trasą od nadawcy do celu */}
      {p.tracer &&
        (() => {
          const tr = p.tracer;
          const t = (now - tr.startedAt) / tr.hopMs;
          if (t < 0) return null;
          const i = Math.min(Math.floor(t), tr.path.length - 1);
          const a = byId.get(tr.path[i]);
          const b = byId.get(tr.path[Math.min(i + 1, tr.path.length - 1)]);
          if (!a || !b) return null;
          const f = i >= tr.path.length - 1 ? 0 : t - i;
          const pa = project(a.lat, a.lon);
          const pb = project(b.lat, b.lon);
          const x = pa.x + (pb.x - pa.x) * f;
          const y = pa.y + (pb.y - pa.y) * f;
          return (
            <g pointerEvents="none" transform={`translate(${x},${y}) scale(${k})`}>
              <circle r={16} fill="var(--map-route)" fillOpacity={0.18} />
              <circle r={8} fill="var(--map-route)" stroke="var(--map-bg)" strokeWidth={2} filter="url(#omninode-glow)" />
              <text y={-14} textAnchor="middle" fontSize={11} fontWeight={800} fill="var(--app-fg)" stroke="var(--map-bg)" strokeWidth={3} paintOrder="stroke" fontFamily="ui-sans-serif, system-ui, sans-serif">
                {Math.min(i + (f > 0.5 ? 1 : 0), tr.path.length - 1)}/{tr.path.length - 1}
              </text>
            </g>
          );
        })()}
    </g>
  );
}
