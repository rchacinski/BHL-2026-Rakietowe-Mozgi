// Geometry helpers for the offline tactical map of Warsaw (no tiles, no network).

export const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Visible area of the tactical map. */
export const WARSAW_BOUNDS = { north: 52.305, south: 52.125, west: 20.905, east: 21.115 };

const REF_LAT = (WARSAW_BOUNDS.north + WARSAW_BOUNDS.south) / 2;
/**
 * Rzutowanie Web Mercator (jak MapLibre / Google Maps), żeby nakładki SVG leżały dokładnie na
 * prawdziwej mapie. Skala: UNITS_PER_KM jednostek na km na szerokości środka mapy.
 */
const R_KM = 6378.137;
/** SVG user units per kilometre. */
export const UNITS_PER_KM = 50;
/** Jednostki SVG na radian w układzie Mercatora. */
export const UNITS_PER_RADIAN = UNITS_PER_KM * R_KM * Math.cos((REF_LAT * Math.PI) / 180);
const rad = (d: number) => (d * Math.PI) / 180;
const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + rad(lat) / 2));
const Y_NORTH = mercY(WARSAW_BOUNDS.north);

export const MAP_WIDTH = rad(WARSAW_BOUNDS.east - WARSAW_BOUNDS.west) * UNITS_PER_RADIAN;
export const MAP_HEIGHT = (Y_NORTH - mercY(WARSAW_BOUNDS.south)) * UNITS_PER_RADIAN;

export function project(lat: number, lon: number): { x: number; y: number } {
  return { x: rad(lon - WARSAW_BOUNDS.west) * UNITS_PER_RADIAN, y: (Y_NORTH - mercY(lat)) * UNITS_PER_RADIAN };
}

export function unproject(x: number, y: number): { lat: number; lon: number } {
  const my = Y_NORTH - y / UNITS_PER_RADIAN;
  return {
    lon: WARSAW_BOUNDS.west + ((x / UNITS_PER_RADIAN) * 180) / Math.PI,
    lat: ((2 * Math.atan(Math.exp(my)) - Math.PI / 2) * 180) / Math.PI,
  };
}

export function metersToUnits(m: number): number {
  return (m / 1000) * UNITS_PER_KM;
}

/** Oś Wisły przez Warszawę (południe → północ), uproszczona z danych OpenStreetMap. */
export const VISTULA: Array<[number, number]> = [
  [52.0923, 21.2159], [52.0983, 21.2110], [52.1049, 21.2063], [52.1093, 21.2023], [52.1156, 21.1864],
  [52.1206, 21.1811], [52.1253, 21.1773], [52.1340, 21.1724], [52.1399, 21.1640], [52.1460, 21.1569],
  [52.1523, 21.1539], [52.1586, 21.1437], [52.1621, 21.1424], [52.1713, 21.1372], [52.1747, 21.1328],
  [52.1831, 21.1148], [52.1883, 21.1088], [52.1947, 21.1052], [52.1975, 21.1042], [52.2066, 21.1024],
  [52.2141, 21.0952], [52.2178, 21.0780], [52.2241, 21.0512], [52.2289, 21.0462], [52.2359, 21.0396],
  [52.2415, 21.0329], [52.2476, 21.0230], [52.2537, 21.0163], [52.2612, 21.0098], [52.2667, 21.0061],
  [52.2711, 21.0048], [52.2777, 21.0033], [52.2846, 20.9983], [52.2901, 20.9904], [52.2955, 20.9731],
  [52.3020, 20.9574], [52.3091, 20.9486], [52.3141, 20.9404], [52.3213, 20.9303], [52.3259, 20.9266],
  [52.3323, 20.9256], [52.3382, 20.9252],
];

export const DISTRICT_LABELS: Array<{ name: string; lat: number; lon: number }> = [
  { name: 'ŚRÓDMIEŚCIE', lat: 52.231, lon: 21.0 },
  { name: 'PRAGA-PŁN', lat: 52.262, lon: 21.045 },
  { name: 'PRAGA-PŁD', lat: 52.235, lon: 21.085 },
  { name: 'MOKOTÓW', lat: 52.19, lon: 21.0 },
  { name: 'WOLA', lat: 52.235, lon: 20.945 },
  { name: 'URSYNÓW', lat: 52.145, lon: 21.03 },
  { name: 'ŻOLIBORZ', lat: 52.272, lon: 20.975 },
  { name: 'OCHOTA', lat: 52.208, lon: 20.965 },
  { name: 'BIELANY', lat: 52.292, lon: 20.94 },
  { name: 'TARGÓWEK', lat: 52.29, lon: 21.06 },
  { name: 'WILANÓW', lat: 52.158, lon: 21.085 },
  { name: 'WŁOCHY', lat: 52.182, lon: 20.925 },
];
