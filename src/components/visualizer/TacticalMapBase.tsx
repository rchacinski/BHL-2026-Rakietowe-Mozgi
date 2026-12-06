// Mapa taktyczna: prawdziwa mapa (OpenStreetMap, offline — patrz src/map/offlineMap.ts) jako podkład
// + nakładki SVG (węzły, zgłoszenia, alerty) w tym samym układzie Web Mercator (geo.ts).
// Przybliżanie kółkiem / przyciskami i przesuwanie przeciągnięciem; podkład podąża za widokiem.

import { createContext, forwardRef, type ReactNode, useContext, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Maximize2, Minus, Plus } from 'lucide-react';
import { BaseMap } from '../../map/BaseMap';
import { MAP_HEIGHT, MAP_WIDTH, unproject, UNITS_PER_KM, UNITS_PER_RADIAN } from './geo';

export interface TacticalMapHandle {
  /** Convert a pointer event's client coordinates to lat/lon. */
  toLatLon(clientX: number, clientY: number): { lat: number; lon: number } | null;
}

interface Props {
  children?: ReactNode;
  className?: string;
  onMapClick?: (lat: number, lon: number) => void;
  dim?: boolean;
}

/**
 * Skala znaczników = jednostki mapy na piksel ekranu. Znaczniki rysowane w skali
 * `useMarkerScale()` mają stały rozmiar w pikselach niezależnie od przybliżenia i wielkości okna.
 * Użycie: `transform={`translate(x,y) scale(${useMarkerScale()})`}`.
 */
const UnitsPerPxContext = createContext(1);
export const useMarkerScale = () => useContext(UnitsPerPxContext);

const FULL = { x: 0, y: 0, w: MAP_WIDTH, h: MAP_HEIGHT };
const MAX_ZOOM = 16;

type View = typeof FULL;

export const TacticalMapBase = forwardRef<TacticalMapHandle, Props>(function TacticalMapBase({ children, className, onMapClick, dim = false }, ref) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<View>(FULL);
  const pan = useRef<{ x: number; y: number; view: View; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const zoom = MAP_WIDTH / view.w;
  const [px, setPx] = useState({ w: 800, h: 800 });
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setPx({ w: el.clientWidth || 1, h: el.clientHeight || 1 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  /** jednostki mapy na 1 piksel ekranu (preserveAspectRatio = meet) */
  const upp = Math.max(view.w / px.w, view.h / px.h);
  // Podkład MapLibre: ten sam środek i skala co widok SVG (512 px na świat przy z=0).
  const center = unproject(view.x + view.w / 2, view.y + view.h / 2);
  const mapZoom = Math.log2((UNITS_PER_RADIAN * 2 * Math.PI) / (512 * upp));

  // Kółko myszy przybliża tylko mapę — nasłuch nie-pasywny, żeby zablokować przewijanie strony.
  const wheelRef = useRef<(e: WheelEvent) => void>(() => {});
  wheelRef.current = (e: WheelEvent) => {
    e.preventDefault();
    const pt = toSvg(e.clientX, e.clientY);
    if (!pt) return;
    // Przybliżenie proporcjonalne do obrotu kółka, jak w typowych mapach internetowych:
    // jeden ząbek myszy (~100 px) ≈ ×1,26 (⅓ poziomu zoomu), touchpad płynnie w drobnych krokach,
    // gest szczypania (ctrlKey) szybciej. Pojedyncze zdarzenie najwyżej ×1,41, żeby nie skakało.
    const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    const levels = Math.max(-0.5, Math.min(0.5, -px / (e.ctrlKey ? 100 : 300)));
    const factor = Math.pow(2, levels);
    if (Math.abs(factor - 1) > 0.001) zoomAt(factor, pt.x, pt.y);
  };
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => wheelRef.current(e);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const toSvg = (clientX: number, clientY: number) => {
    const ctm = svgRef.current?.getScreenCTM();
    if (!ctm) return null;
    return new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
  };
  const toLatLon = (clientX: number, clientY: number) => {
    const pt = toSvg(clientX, clientY);
    return pt ? unproject(pt.x, pt.y) : null;
  };
  useImperativeHandle(ref, () => ({ toLatLon }));

  const clampView = (v: View): View => {
    const w = Math.min(FULL.w, Math.max(FULL.w / MAX_ZOOM, v.w));
    const h = (w / FULL.w) * FULL.h;
    return { w, h, x: Math.min(FULL.w - w, Math.max(0, v.x)), y: Math.min(FULL.h - h, Math.max(0, v.y)) };
  };

  const zoomAt = (factor: number, cx = view.x + view.w / 2, cy = view.y + view.h / 2) => {
    setView((v) => {
      const w = v.w / factor;
      const h = v.h / factor;
      return clampView({ w, h, x: cx - ((cx - v.x) / v.w) * w, y: cy - ((cy - v.y) / v.h) * h });
    });
  };

  return (
    <div className={`relative overflow-hidden ${className ?? ''}`}>
      <BaseMap center={center} zoom={mapZoom} />
      <svg
        ref={svgRef}
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        preserveAspectRatio="xMidYMid meet"
        className="relative h-full w-full"
        style={{ touchAction: 'none', userSelect: 'none', overscrollBehavior: 'contain', cursor: pan.current?.moved ? 'grabbing' : undefined }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          pan.current = { x: e.clientX, y: e.clientY, view, moved: false };
        }}
        onPointerMove={(e) => {
          const p = pan.current;
          if (!p || zoom <= 1.001) return;
          if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5) return;
          p.moved = true;
          const ctm = svgRef.current?.getScreenCTM();
          if (!ctm) return;
          setView(clampView({ ...p.view, x: p.view.x - (e.clientX - p.x) / ctm.a, y: p.view.y - (e.clientY - p.y) / ctm.d }));
        }}
        onPointerUp={() => {
          suppressClick.current = !!pan.current?.moved;
          pan.current = null;
        }}
        onPointerLeave={() => {
          pan.current = null;
        }}
        onClick={(e) => {
          if (suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          if (!onMapClick) return;
          const ll = toLatLon(e.clientX, e.clientY);
          if (ll) onMapClick(ll.lat, ll.lon);
        }}
      >
        <defs>
          <filter id="omninode-glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="3" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* przezroczysta warstwa łapiąca kliknięcia/przeciąganie nad podkładem */}
        <rect width={MAP_WIDTH} height={MAP_HEIGHT} fill="transparent" />
        {dim && <rect x={view.x} y={view.y} width={view.w} height={view.h} fill="var(--map-bg)" opacity={0.25} pointerEvents="none" />}

        <UnitsPerPxContext.Provider value={upp}>{children}</UnitsPerPxContext.Provider>

        <g fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize={11 * upp} fontWeight={700} fill="var(--app-fg)" stroke="var(--map-bg)" strokeWidth={0} pointerEvents="none">
          <line x1={view.x + 14 * upp} y1={view.y + view.h - 16 * upp} x2={view.x + 14 * upp + UNITS_PER_KM} y2={view.y + view.h - 16 * upp} stroke="var(--app-fg)" strokeWidth={2.5 * upp} />
          <text x={view.x + 14 * upp} y={view.y + view.h - 22 * upp}>
            1 km
          </text>
        </g>
      </svg>

      <div className="absolute bottom-2 right-2 flex flex-col overflow-hidden rounded-lg border border-slate-700 bg-slate-950/90">
        <MapBtn label="Przybliż" onClick={() => zoomAt(1.5)}>
          <Plus size={16} />
        </MapBtn>
        <MapBtn label="Oddal" onClick={() => zoomAt(1 / 1.5)}>
          <Minus size={16} />
        </MapBtn>
        <MapBtn label="Cała mapa" onClick={() => setView(FULL)}>
          <Maximize2 size={14} />
        </MapBtn>
      </div>
    </div>
  );
});

function MapBtn({ label, onClick, children }: { label: string; onClick(): void; children: ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick} className="flex h-9 w-9 items-center justify-center text-slate-300 hover:bg-slate-800 hover:text-white">
      {children}
    </button>
  );
}
