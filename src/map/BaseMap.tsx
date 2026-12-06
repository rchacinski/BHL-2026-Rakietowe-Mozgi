// Podkład z prawdziwą mapą (MapLibre, offline) pod nakładkami SVG mapy taktycznej.
// Nieinteraktywny: położenie i przybliżenie ustawia rodzic (TacticalMapBase).

import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useTheme } from '../components/shell/session';
import { loadMapStyle, MAP_ATTRIBUTION } from './offlineMap';

interface Props {
  center: { lat: number; lon: number };
  zoom: number;
}

export function BaseMap({ center, zoom }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const theme = useTheme();
  const [failed, setFailed] = useState(false);
  const view = useRef({ center, zoom });
  view.current = { center, zoom };

  useEffect(() => {
    if (!el.current) return;
    let m: maplibregl.Map;
    try {
      m = new maplibregl.Map({
        container: el.current,
        style: { version: 8, sources: {}, layers: [] },
        center: [view.current.center.lon, view.current.center.lat],
        zoom: view.current.zoom,
        interactive: false,
        attributionControl: false,
        fadeDuration: 0,
      });
    } catch {
      setFailed(true);
      return;
    }
    map.current = m;
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadMapStyle(theme)
      .then((style) => {
        if (!cancelled) map.current?.setStyle(style);
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [theme]);

  useEffect(() => {
    map.current?.jumpTo({ center: [center.lon, center.lat], zoom });
  }, [center.lat, center.lon, zoom]);

  return (
    <div className="absolute inset-0" style={{ background: 'var(--map-bg)' }}>
      {/* styl inline: klasa .maplibregl-map nadpisuje position na relative */}
      <div ref={el} style={{ position: 'absolute', inset: 0 }} />
      <span className="pointer-events-none absolute bottom-0.5 left-1/2 -translate-x-1/2 text-[9px] text-slate-500">{MAP_ATTRIBUTION}</span>
      {failed && (
        <span className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 rounded bg-slate-900/90 px-2 py-1 text-xs text-amber-300">
          Mapa niepobrana — połącz się z internetem i pobierz mapę offline
        </span>
      )}
    </div>
  );
}
