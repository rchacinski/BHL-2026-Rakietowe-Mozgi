import React, { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import type * as GeoJSON from 'geojson';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  AlertTriangle,
  Crosshair,
  Droplets,
  Flame,
  HeartPulse,
  MapPin,
  Navigation,
  Send,
  Shield,
  TrafficCone,
  X,
  Zap,
  ZapOff,
} from 'lucide-react';
import { HazardCode, ResourceCode } from '../../shared/contracts';
import { useTheme } from '../shell/session';
import { loadMapStyle, MAP_ATTRIBUTION } from '../../map/offlineMap';
import {
  formatDistance,
  formatTimeShort,
  type GeoPoint,
  type GlobalAlertItem,
  HAZARD_META,
  haversineDistanceMeters,
  type HazardPin,
  RESOURCE_META,
  type ResourcePin,
} from './types';

interface CrisisMapProps {
  userLocation: GeoPoint;
  resources: ResourcePin[];
  hazards: HazardPin[];
  activeAlert: GlobalAlertItem | null;
  onReportHazard: (report: {
    code: HazardCode;
    note: string;
    lat: number;
    lon: number;
  }) => void;
  focusPoint?: GeoPoint | null;
}

type SelectedItem =
  | { kind: 'resource'; data: ResourcePin }
  | { kind: 'hazard'; data: HazardPin }
  | { kind: 'alert'; data: GlobalAlertItem }
  | null;

/** Nasze warstwy (strefy zagrożeń) doklejane na wierzch stylu mapy — także po zmianie motywu. */
function withDangerLayers(style: maplibregl.StyleSpecification, data: GeoJSON.FeatureCollection): maplibregl.StyleSpecification {
  return {
    ...style,
    sources: { ...style.sources, dangerZones: { type: 'geojson', data } },
    layers: [
      ...style.layers,
      { id: 'danger-zones-fill', type: 'fill', source: 'dangerZones', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.25 } },
      { id: 'danger-zones-outline', type: 'line', source: 'dangerZones', paint: { 'line-color': ['get', 'color'], 'line-width': 2.5 } },
    ],
  };
}

function createCirclePolygon(center: GeoPoint, radiusMeters: number, points = 32): GeoJSON.Polygon {
  const coords: [number, number][] = [];
  const earthRadius = 6371000;
  const latRad = (center.lat * Math.PI) / 180;
  for (let i = 0; i <= points; i++) {
    const angle = (i / points) * 2 * Math.PI;
    const dLat = (radiusMeters * Math.cos(angle)) / earthRadius;
    const dLon = (radiusMeters * Math.sin(angle)) / (earthRadius * Math.cos(latRad));
    coords.push([
      center.lon + (dLon * 180) / Math.PI,
      center.lat + (dLat * 180) / Math.PI,
    ]);
  }
  return { type: 'Polygon', coordinates: [coords] };
}

const HAZARD_EMOJI: Record<HazardCode, string> = {
  [HazardCode.FLOOD]: '🌊',
  [HazardCode.FIRE]: '🔥',
  [HazardCode.POWER_OUTAGE]: '⚡',
  [HazardCode.MEDICAL_EMERGENCY]: '🚑',
  [HazardCode.ROAD_BLOCKED]: '🚧',
};

const RESOURCE_EMOJI: Record<ResourceCode, string> = {
  [ResourceCode.WATER]: '💧',
  [ResourceCode.GENERATOR]: '🔌',
  [ResourceCode.SHELTER]: '🏠',
  [ResourceCode.MEDICAL_POINT]: '➕',
};

function getHazardIcon(code: HazardCode) {
  switch (code) {
    case HazardCode.FLOOD:
      return Droplets;
    case HazardCode.FIRE:
      return Flame;
    case HazardCode.POWER_OUTAGE:
      return ZapOff;
    case HazardCode.MEDICAL_EMERGENCY:
      return HeartPulse;
    case HazardCode.ROAD_BLOCKED:
      return TrafficCone;
  }
}

function getResourceIcon(code: ResourceCode) {
  switch (code) {
    case ResourceCode.WATER:
      return Droplets;
    case ResourceCode.GENERATOR:
      return Zap;
    case ResourceCode.SHELTER:
      return Shield;
    case ResourceCode.MEDICAL_POINT:
      return HeartPulse;
  }
}

export const CrisisMap: React.FC<CrisisMapProps> = ({
  userLocation,
  resources,
  hazards,
  activeAlert,
  onReportHazard,
  focusPoint,
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);

  const [webglFailed, setWebglFailed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [reportNote, setReportNote] = useState('');
  const [selectedItem, setSelectedItem] = useState<SelectedItem>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'resources' | 'hazards'>('all');
  const [justReportedLabel, setJustReportedLabel] = useState<string | null>(null);
  const theme = useTheme();

  const dangerCirclesGeoJson = useMemo<GeoJSON.FeatureCollection>(() => {
    const features: GeoJSON.Feature[] = hazards.map((h) => ({
      type: 'Feature',
      properties: {
        color: HAZARD_META[h.code].color,
      },
      geometry: createCirclePolygon({ lat: h.lat, lon: h.lon }, h.radiusMeters || 250),
    }));
    if (activeAlert) {
      features.push({
        type: 'Feature',
        properties: { color: '#ef4444' },
        geometry: createCirclePolygon({ lat: activeAlert.lat, lon: activeAlert.lon }, 450),
      });
    }
    return { type: 'FeatureCollection', features };
  }, [hazards, activeAlert]);

  const dangerRef = useRef(dangerCirclesGeoJson);
  dangerRef.current = dangerCirclesGeoJson;
  const [mapMissing, setMapMissing] = useState(false);

  // Prawdziwa mapa (OpenStreetMap) z pamięci offline — patrz src/map/offlineMap.ts.
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    try {
      const map = new maplibregl.Map({
        container: mapContainerRef.current,
        center: [userLocation.lon, userLocation.lat],
        zoom: 14,
        minZoom: 9,
        maxZoom: 18,
        attributionControl: false,
        style: { version: 8, sources: {}, layers: [] },
      });

      mapRef.current = map;
    } catch {
      setWebglFailed(true);
    }

    return () => {
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Styl mapy wg motywu (jasny / ciemny); strefy zagrożeń zostają na wierzchu.
  useEffect(() => {
    let cancelled = false;
    loadMapStyle(theme)
      .then((style) => {
        if (cancelled || !mapRef.current) return;
        mapRef.current.setStyle(withDangerLayers(style, dangerRef.current));
        setMapMissing(false);
      })
      .catch(() => setMapMissing(true));
    return () => {
      cancelled = true;
    };
  }, [theme]);

  // Keep danger zones GeoJSON updated
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const src = map.getSource('dangerZones') as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData(dangerCirclesGeoJson);
    }
  }, [dangerCirclesGeoJson]);

  // Fly to focusPoint when requested (e.g. from Global Alert Banner)
  useEffect(() => {
    if (!focusPoint || !mapRef.current) return;
    mapRef.current.flyTo({
      center: [focusPoint.lon, focusPoint.lat],
      zoom: 13.8,
      duration: 600,
    });
  }, [focusPoint]);

  // Render interactive DOM markers on MapLibre
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];

    // User GPS marker
    const userEl = document.createElement('div');
    userEl.className = 'relative flex items-center justify-center w-7 h-7';
    userEl.innerHTML = `
      <span class="absolute w-7 h-7 rounded-full bg-cyan-400/35 animate-ping"></span>
      <span class="relative w-4 h-4 rounded-full border-[3px] shadow" style="background:#22d3ee;border-color:#fff"></span>
    `;
    markersRef.current.push(
      new maplibregl.Marker({ element: userEl })
        .setLngLat([userLocation.lon, userLocation.lat])
        .addTo(map)
    );

    // Resource pins
    if (filterMode === 'all' || filterMode === 'resources') {
      resources.forEach((res) => {
        const meta = RESOURCE_META[res.code];
        const depleted = res.status === 'WYCZERPANY';
        const el = document.createElement('button');
        el.type = 'button';
        el.ariaLabel = res.name;
        el.title = `${meta.label}: ${res.name}`;
        el.className = 'w-9 h-9 rounded-full flex items-center justify-center shadow-lg text-base';
        el.style.background = depleted ? '#64748b' : meta.color;
        el.style.border = '3px solid #ffffff';
        el.style.opacity = depleted ? '0.75' : '1';
        el.textContent = RESOURCE_EMOJI[res.code];
        el.onclick = (ev) => {
          ev.stopPropagation();
          setSelectedItem({ kind: 'resource', data: res });
        };
        markersRef.current.push(
          new maplibregl.Marker({ element: el })
            .setLngLat([res.lon, res.lat])
            .addTo(map)
        );
      });
    }

    // Hazard pins
    if (filterMode === 'all' || filterMode === 'hazards') {
      hazards.forEach((haz) => {
        const meta = HAZARD_META[haz.code];
        const el = document.createElement('button');
        el.type = 'button';
        el.ariaLabel = meta.label;
        el.title = meta.label;
        el.className = 'w-9 h-9 rounded-lg flex items-center justify-center shadow-lg text-base';
        el.style.background = meta.color;
        el.style.border = '3px solid #ffffff';
        el.textContent = HAZARD_EMOJI[haz.code];
        el.onclick = (ev) => {
          ev.stopPropagation();
          setSelectedItem({ kind: 'hazard', data: haz });
        };
        markersRef.current.push(
          new maplibregl.Marker({ element: el })
            .setLngLat([haz.lon, haz.lat])
            .addTo(map)
        );
      });
    }

    // Global Alert epicenter
    if (activeAlert) {
      const alertEl = document.createElement('button');
      alertEl.type = 'button';
      alertEl.className = 'w-10 h-10 rounded-full flex items-center justify-center shadow-xl text-lg';
      alertEl.style.background = '#dc2626';
      alertEl.style.border = '3px solid #fcd34d';
      alertEl.textContent = '⚠️';
      alertEl.onclick = (ev) => {
        ev.stopPropagation();
        setSelectedItem({ kind: 'alert', data: activeAlert });
      };
      markersRef.current.push(
        new maplibregl.Marker({ element: alertEl })
          .setLngLat([activeAlert.lon, activeAlert.lat])
          .addTo(map)
      );
    }
  }, [
    userLocation,
    resources,
    hazards,
    activeAlert,
    filterMode,
  ]);

  const handleQuickDispatch = (code: HazardCode) => {
    // Zgłoszenie zawsze z miejsca, w którym jest użytkownik — bez wskazywania punktu na mapie.
    const target = userLocation;
    onReportHazard({
      code,
      note: reportNote.trim(),
      lat: target.lat,
      lon: target.lon,
    });
    setJustReportedLabel(HAZARD_META[code].shortLabel);
    setReportNote('');
    setDrawerOpen(false);
    setTimeout(() => setJustReportedLabel(null), 4000);
  };

  const handleRecenter = () => {
    if (mapRef.current) {
      mapRef.current.flyTo({
        center: [userLocation.lon, userLocation.lat],
        zoom: 13.0,
        duration: 400,
      });
    }
  };

  // Fallback SVG projection helper if WebGL is unavailable
  const projectToSvg = (pt: GeoPoint) => {
    const minLon = 20.96;
    const maxLon = 21.08;
    const minLat = 52.185;
    const maxLat = 52.265;
    const x = ((pt.lon - minLon) / (maxLon - minLon)) * 400;
    const y = (1 - (pt.lat - minLat) / (maxLat - minLat)) * 320;
    return { x, y };
  };

  return (
    <div className="relative flex flex-col h-full w-full bg-slate-950 overflow-hidden">
      {/* Filtry + wyśrodkowanie */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-950 border-b border-slate-800 z-10">
        <div className="flex items-center gap-1.5">
          {(
            [
              ['all', 'Wszystko'],
              ['resources', 'Pomoc'],
              ['hazards', 'Zagrożenia'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => setFilterMode(mode)}
              className={`min-h-[40px] px-3.5 rounded-full text-sm font-bold ${
                filterMode === mode ? 'bg-cyan-500 text-slate-950' : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={handleRecenter}
          aria-label="Pokaż moją pozycję"
          title="Pokaż moją pozycję"
          className="min-h-[40px] min-w-[40px] rounded-full border border-slate-700 text-cyan-400 flex items-center justify-center"
        >
          <Crosshair className="w-5 h-5" />
        </button>
      </div>

      {/* Offline Map Canvas */}
      <div className="relative flex-1 w-full">
        {!webglFailed ? (
          <>
            <div ref={mapContainerRef} className="w-full h-full" style={{ background: 'var(--map-bg)' }} />
            <span className="pointer-events-none absolute bottom-0.5 left-1 text-[9px] text-slate-500">{MAP_ATTRIBUTION}</span>
            {mapMissing && (
              <div className="pointer-events-none absolute inset-x-3 top-3 rounded-xl bg-slate-900/95 border border-amber-600/60 p-3 text-xs font-semibold text-amber-200">
                Mapa nie jest pobrana. Połącz się z internetem i w Profilu wybierz „Pobierz mapę Warszawy”.
              </div>
            )}
          </>
        ) : (
          <svg
            viewBox="0 0 400 320"
            className="w-full h-full select-none"
            style={{ background: 'var(--map-bg)' }}
            preserveAspectRatio="xMidYMid slice"
          >
            {/* Tactical Grid */}
            {Array.from({ length: 9 }).map((_, idx) => (
              <line
                key={`v-${idx}`}
                x1={idx * 50}
                y1={0}
                x2={idx * 50}
                y2={320}
                stroke="var(--map-grid)"
                strokeWidth="1"
              />
            ))}
            {Array.from({ length: 7 }).map((_, idx) => (
              <line
                key={`h-${idx}`}
                x1={0}
                y1={idx * 50}
                x2={400}
                y2={idx * 50}
                stroke="var(--map-grid)"
                strokeWidth="1"
              />
            ))}
            {/* Vistula River */}
            <path
              d="M 210 0 Q 245 110 275 210 T 330 320 L 355 320 Q 295 210 265 110 T 230 0 Z"
              fill="var(--map-river)"
            />
            <text x="275" y="160" fill="#38bdf8" fontSize="9" opacity="0.55">
              WISŁA
            </text>
            {/* Resource Pins */}
            {(filterMode === 'all' || filterMode === 'resources') &&
              resources.map((res) => {
                const { x, y } = projectToSvg(res);
                const meta = RESOURCE_META[res.code];
                return (
                  <g
                    key={res.id}
                    transform={`translate(${x}, ${y})`}
                    onClick={() => setSelectedItem({ kind: 'resource', data: res })}
                    className="cursor-pointer"
                  >
                    <circle
                      r="9"
                      fill={res.status === 'WYCZERPANY' ? '#475569' : meta.color}
                      stroke="#fff"
                      strokeWidth="1.5"
                    />
                  </g>
                );
              })}
            {/* Hazard Pins */}
            {(filterMode === 'all' || filterMode === 'hazards') &&
              hazards.map((haz) => {
                const { x, y } = projectToSvg(haz);
                const meta = HAZARD_META[haz.code];
                return (
                  <g
                    key={haz.id}
                    transform={`translate(${x}, ${y})`}
                    onClick={() => setSelectedItem({ kind: 'hazard', data: haz })}
                    className="cursor-pointer"
                  >
                    <circle r="20" fill={meta.color} fillOpacity="0.2" stroke={meta.color} />
                    <circle r="8" fill={meta.color} stroke="#fff" strokeWidth="1.5" />
                  </g>
                );
              })}
            {/* User GPS */}
            {(() => {
              const { x, y } = projectToSvg(userLocation);
              return (
                <circle
                  cx={x}
                  cy={y}
                  r="7"
                  fill="#22d3ee"
                  stroke="#ffffff"
                  strokeWidth="2.5"
                />
              );
            })()}
          </svg>
        )}

        {justReportedLabel && (
          <div className="absolute top-3 left-3 right-3 z-20 px-3 py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-bold shadow-xl">
            ✓ Zgłoszenie wysłane: {justReportedLabel}
          </div>
        )}

        {/* Selected Pin Detail Card */}
        {selectedItem && !drawerOpen && (
          <div className="absolute bottom-20 left-3 right-3 z-20 rounded-xl bg-slate-900/95 border border-slate-700 p-3.5 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2.5">
                {selectedItem.kind === 'resource' && (
                  <>
                    {(() => {
                      const Icon = getResourceIcon(selectedItem.data.code);
                      return (
                        <div className="p-2 rounded-lg bg-slate-800 border border-slate-700 text-cyan-300">
                          <Icon className="w-5 h-5" />
                        </div>
                      );
                    })()}
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-bold text-white">
                          {selectedItem.data.name}
                        </h3>
                        <span
                          className={`text-[10px] font-extrabold px-2 py-0.5 rounded border ${
                            selectedItem.data.status === 'AKTYWNY'
                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                              : 'bg-red-500/20 text-red-300 border-red-500/50'
                          }`}
                        >
                          {selectedItem.data.status}
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 mt-1">
                        {selectedItem.data.description}
                      </p>
                      <p className="text-[11px] text-cyan-400 font-semibold mt-1 flex items-center gap-1">
                        <Navigation className="w-3 h-3" />
                        Odległość:{' '}
                        {formatDistance(
                          haversineDistanceMeters(userLocation, selectedItem.data)
                        )}
                      </p>
                    </div>
                  </>
                )}

                {selectedItem.kind === 'hazard' && (
                  <>
                    {(() => {
                      const Icon = getHazardIcon(selectedItem.data.code);
                      return (
                        <div className="p-2 rounded-lg bg-red-950 border border-red-600 text-red-300">
                          <Icon className="w-5 h-5" />
                        </div>
                      );
                    })()}
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-bold text-white">
                          {HAZARD_META[selectedItem.data.code].label}
                        </h3>
                        <span
                          className={`text-[10px] font-extrabold px-2 py-0.5 rounded border ${
                            selectedItem.data.verified
                              ? 'bg-red-500/20 text-red-300 border-red-500/50'
                              : 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                          }`}
                        >
                          {selectedItem.data.verified ? 'POTWIERDZONE' : 'ZGŁOSZONE'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 mt-1">
                        {selectedItem.data.note || 'Brak dodatkowego opisu.'}
                      </p>
                      <p className="text-xs text-slate-400 mt-1">
                        {formatTimeShort(selectedItem.data.timestamp)} ·{' '}
                        {formatDistance(
                          haversineDistanceMeters(userLocation, selectedItem.data)
                        )}
                      </p>
                    </div>
                  </>
                )}

                {selectedItem.kind === 'alert' && (
                  <>
                    <div className="p-2 rounded-lg bg-red-600 text-white">
                      <AlertTriangle className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-extrabold text-red-200">
                        {selectedItem.data.title}
                      </h3>
                      <p className="text-xs text-slate-200 mt-1">
                        {selectedItem.data.instructions}
                      </p>
                      <p className="text-[11px] text-amber-300 font-semibold mt-1">
                        Strefa zagrożenia ·{' '}
                        {formatDistance(
                          haversineDistanceMeters(userLocation, selectedItem.data)
                        )}{' '}
                        od Ciebie
                      </p>
                    </div>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => setSelectedItem(null)}
                aria-label="Zamknij szczegóły"
                className="min-h-[40px] min-w-[40px] rounded-lg bg-slate-800 text-slate-300 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Primary Emergency Action Button (Click 1 of 2) */}
        {!drawerOpen && (
          <div className="absolute bottom-3 left-3 right-3 z-10">
            <button
              type="button"
              onClick={() => {
                setSelectedItem(null);
                setDrawerOpen(true);
              }}
              className="w-full min-h-[56px] rounded-2xl bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-black text-base tracking-wide shadow-2xl border-2 border-red-400 flex items-center justify-center gap-2.5"
            >
              <AlertTriangle className="w-6 h-6" />
              ZGŁOŚ ZAGROŻENIE
            </button>
          </div>
        )}

        {/* 2-Click Report Hazard Drawer */}
        {drawerOpen && (
          <div className="absolute inset-x-0 bottom-0 z-30 rounded-t-2xl bg-slate-900 border-t-2 border-red-500 p-4 shadow-2xl max-h-[82%] overflow-y-auto">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h2 className="text-base font-black text-white flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5 text-red-400" />
                  Zgłoś zagrożenie
                </h2>
                <p className="text-xs text-slate-400 mt-0.5 flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-cyan-400" />
                  Zgłoszenie z Twojej aktualnej pozycji
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Anuluj zgłoszenie"
                className="min-h-[48px] min-w-[48px] rounded-xl bg-slate-800 border border-slate-700 text-slate-200 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Optional 1-line note */}
            <input
              type="text"
              maxLength={60}
              value={reportNote}
              onChange={(e) => setReportNote(e.target.value)}
              placeholder="Krótki opis (opcjonalnie)"
              className="w-full min-h-[48px] px-3.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400 mb-3"
            />

            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
              Wybierz rodzaj — zgłoszenie wyśle się od razu:
            </p>

            {/* Click 2: Immediate dispatch buttons (>= 52px touch targets) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {(
                [
                  HazardCode.FLOOD,
                  HazardCode.FIRE,
                  HazardCode.POWER_OUTAGE,
                  HazardCode.MEDICAL_EMERGENCY,
                  HazardCode.ROAD_BLOCKED,
                ] as HazardCode[]
              ).map((code) => {
                const meta = HAZARD_META[code];
                const Icon = getHazardIcon(code);
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => handleQuickDispatch(code)}
                    className={`min-h-[54px] px-4 rounded-xl border-2 font-extrabold text-sm flex items-center justify-between transition-transform active:scale-[0.98] ${meta.bgClass} ${meta.borderClass}`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="w-5 h-5" />
                      {meta.shortLabel}
                    </span>
                    <Send className="w-4 h-4 opacity-80" />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
