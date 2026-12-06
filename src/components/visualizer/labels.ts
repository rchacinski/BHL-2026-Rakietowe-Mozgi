import { HazardCode, MsgType, Priority, ResourceCode } from '../../shared/contracts';

export const PRIORITY_COLOR: Record<Priority, string> = {
  [Priority.CRITICAL]: '#ef4444',
  [Priority.HIGH]: '#f97316',
  [Priority.MEDIUM]: '#facc15',
  [Priority.LOW]: '#a78bfa',
};

export const PRIORITY_LABEL: Record<Priority, string> = {
  [Priority.CRITICAL]: 'P0 KRYTYCZNY',
  [Priority.HIGH]: 'P1 WYSOKI',
  [Priority.MEDIUM]: 'P2 ŚREDNI',
  [Priority.LOW]: 'P3 NISKI',
};

export const MSG_LABEL: Record<MsgType, string> = {
  [MsgType.GLOBAL_ALERT]: 'ALERT GLOBALNY',
  [MsgType.HAZARD_REPORT]: 'ZGŁOSZENIE',
  [MsgType.RESOURCE_UPDATE]: 'ZASOBY',
  [MsgType.P2P_DM]: 'DM P2P (E2EE)',
  [MsgType.ACK]: 'ACK',
};

export const HAZARD_LABEL: Record<HazardCode, string> = {
  [HazardCode.FLOOD]: 'Zalanie',
  [HazardCode.FIRE]: 'Pożar',
  [HazardCode.POWER_OUTAGE]: 'Brak prądu',
  [HazardCode.MEDICAL_EMERGENCY]: 'Ranni / pomoc medyczna',
  [HazardCode.ROAD_BLOCKED]: 'Blokada drogi',
};

export const HAZARD_EMOJI: Record<HazardCode, string> = {
  [HazardCode.FLOOD]: '🌊',
  [HazardCode.FIRE]: '🔥',
  [HazardCode.POWER_OUTAGE]: '⚡',
  [HazardCode.MEDICAL_EMERGENCY]: '🚑',
  [HazardCode.ROAD_BLOCKED]: '🚧',
};

export const RESOURCE_LABEL: Record<ResourceCode, string> = {
  [ResourceCode.WATER]: 'Punkt wody',
  [ResourceCode.GENERATOR]: 'Agregat prądotwórczy',
  [ResourceCode.SHELTER]: 'Schron / miejsce tymczasowe',
  [ResourceCode.MEDICAL_POINT]: 'Punkt medyczny',
};

export function hazardLabel(code: number): string {
  return HAZARD_LABEL[code as HazardCode] ?? `Kod 0x${code.toString(16)}`;
}

export function timeAgo(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s temu`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min temu`;
  return `${Math.round(m / 60)} h temu`;
}

export function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString('pl-PL', { hour12: false });
}
