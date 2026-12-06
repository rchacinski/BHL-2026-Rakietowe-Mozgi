// Municipal resources managed by the Command Center. Mirrors Agent 1's `seedInitialWarsawData()`
// (same ids/locations) so RESOURCE_UPDATE packets match pins on the citizen map.
//
// RESOURCE_UPDATE wire format (PRIO_2, signed by the Command Center):
//   header.subtype = ResourceCode, header.lat/lon = resource position,
//   payload       = "<resourceId>:<STATUS>"   e.g. "W1:DEPLETED"   (≈ 11 bytes)

import { ResourceCode } from '../../shared/contracts';

export type ResourceStatus = 'ACTIVE' | 'LOW' | 'DEPLETED';

export interface CrisisResource {
  id: string;
  code: ResourceCode;
  name: string;
  lat: number;
  lon: number;
  status: ResourceStatus;
  capacity: string;
  updatedAt: number;
}

const now = Date.now();

export const SEED_RESOURCES: CrisisResource[] = [
  { id: 'W1', code: ResourceCode.WATER, name: 'Punkt wody — Politechnika Warszawska', lat: 52.2206, lon: 21.0101, status: 'ACTIVE', capacity: '4 000 L', updatedAt: now },
  { id: 'W2', code: ResourceCode.WATER, name: 'Punkt wody — Stadion Narodowy', lat: 52.2395, lon: 21.0458, status: 'ACTIVE', capacity: '12 000 L', updatedAt: now },
  { id: 'W3', code: ResourceCode.WATER, name: 'Punkt wody — Metro Centrum', lat: 52.231, lon: 21.0105, status: 'LOW', capacity: '600 L', updatedAt: now },
  { id: 'G1', code: ResourceCode.GENERATOR, name: 'Agregat — Szpital Banacha (UCK WUM)', lat: 52.2105, lon: 20.985, status: 'ACTIVE', capacity: '250 kVA', updatedAt: now },
  { id: 'G2', code: ResourceCode.GENERATOR, name: 'Agregat — Szpital Praski', lat: 52.251, lon: 21.039, status: 'ACTIVE', capacity: '120 kVA', updatedAt: now },
  { id: 'S1', code: ResourceCode.SHELTER, name: 'Schron — Szkoła Podstawowa nr 12', lat: 52.2005, lon: 21.031, status: 'ACTIVE', capacity: '300 os.', updatedAt: now },
  { id: 'S2', code: ResourceCode.SHELTER, name: 'Miejsce tymczasowe — Hala Torwar', lat: 52.2213, lon: 21.0425, status: 'ACTIVE', capacity: '1 500 os.', updatedAt: now },
  { id: 'M1', code: ResourceCode.MEDICAL_POINT, name: 'Punkt medyczny — Pl. Defilad', lat: 52.2312, lon: 21.0035, status: 'ACTIVE', capacity: '6 stanowisk', updatedAt: now },
];

export const STATUS_STYLE: Record<ResourceStatus, { label: string; cls: string; dot: string }> = {
  ACTIVE: { label: 'AKTYWNY', cls: 'bg-emerald-500 text-black', dot: '#10b981' },
  LOW: { label: 'NISKI STAN', cls: 'bg-amber-500 text-black', dot: '#f59e0b' },
  DEPLETED: { label: 'WYCZERPANY', cls: 'bg-red-600 text-white', dot: '#ef4444' },
};

export const RESOURCE_ICON: Record<ResourceCode, string> = {
  [ResourceCode.WATER]: '💧',
  [ResourceCode.GENERATOR]: '⚡',
  [ResourceCode.SHELTER]: '🏠',
  [ResourceCode.MEDICAL_POINT]: '✚',
};
