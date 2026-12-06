// Command Center local state: dispatcher decisions, managed resources, issued alerts.
// Persisted in localStorage so a page refresh during the demo loses nothing.

import { useSyncExternalStore } from 'react';
import { HazardCode, MsgType, Priority } from '../../shared/contracts';
import { COMMAND_CENTER_ID } from '../visualizer/demoTopology';
import { MAX_PAYLOAD_LEN } from '../../shared/protocolLimits';
import { toHex, truncateUtf8 } from '../visualizer/frameCodec';
import { hazardLabel } from '../visualizer/labels';
import { meshBus } from '../visualizer/meshBus';
import { type CrisisResource, type ResourceStatus, SEED_RESOURCES } from './resources';
import type { HazardCluster } from './triageEngine';

export interface IssuedAlert {
  packetId: string;
  text: string;
  code: HazardCode;
  lat: number;
  lon: number;
  radiusM: number;
  issuedAt: number;
  signatureHex: string;
  frameBytes: number;
  clusterId?: string;
}

export interface CommandState {
  decisions: Record<string, 'BROADCAST' | 'REJECTED'>;
  resources: CrisisResource[];
  alerts: IssuedAlert[];
  alertTarget: { lat: number; lon: number };
  selectedClusterId: string | null;
}

const KEY = 'aegis.command.v1';

function load(): CommandState {
  const fallback: CommandState = {
    decisions: {},
    resources: SEED_RESOURCES,
    alerts: [],
    alertTarget: { lat: 52.2165, lon: 21.0435 },
    selectedClusterId: null,
  };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fallback;
    return { ...fallback, ...(JSON.parse(raw) as Partial<CommandState>), selectedClusterId: null };
  } catch {
    return fallback;
  }
}

let state: CommandState = load();
const listeners = new Set<() => void>();

function set(patch: Partial<CommandState>) {
  state = { ...state, ...patch };
  try {
    const { decisions, resources, alerts, alertTarget } = state;
    localStorage.setItem(KEY, JSON.stringify({ decisions, resources, alerts, alertTarget }));
  } catch {
    /* storage unavailable — keep in memory */
  }
  listeners.forEach((l) => l());
}

export function useCommand<T>(select: (s: CommandState) => T): T {
  return select(
    useSyncExternalStore(
      (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      () => state,
    ),
  );
}

export const command = {
  get: () => state,

  selectCluster(id: string | null) {
    set({ selectedClusterId: id });
  },

  setAlertTarget(lat: number, lon: number) {
    set({ alertTarget: { lat, lon } });
  },

  /** Sign (Ed25519) + encode + flood a PRIO_0 GLOBAL_ALERT from the Command Center node. */
  broadcastAlert(a: { text: string; code: HazardCode; lat: number; lon: number; radiusM: number; clusterId?: string }): IssuedAlert {
    const frame = meshBus.send(
      {
        type: MsgType.GLOBAL_ALERT,
        priority: Priority.CRITICAL,
        senderId: COMMAND_CENTER_ID,
        lat: a.lat,
        lon: a.lon,
        subtype: a.code,
        payloadText: truncateUtf8(a.text, MAX_PAYLOAD_LEN[MsgType.GLOBAL_ALERT]),
      },
      COMMAND_CENTER_ID,
    );
    const issued: IssuedAlert = {
      packetId: frame.packet.packetId,
      text: frame.packet.payloadText,
      code: a.code,
      lat: a.lat,
      lon: a.lon,
      radiusM: a.radiusM,
      issuedAt: Date.now(),
      signatureHex: frame.auth ? toHex(frame.auth) : '',
      frameBytes: frame.bytes.length,
      clusterId: a.clusterId,
    };
    set({ alerts: [issued, ...state.alerts].slice(0, 50) });
    meshBus.log('crit', `Sztab wysłał podpisany alert do mieszkańców: „${issued.text}”`);
    return issued;
  },

  approveCluster(c: HazardCluster) {
    const note = c.notes[0] ? ` — ${c.notes[0]}` : '';
    const text = `${hazardLabel(c.code).toUpperCase()}${note}. Omijaj rejon!`;
    this.broadcastAlert({ text, code: c.code, lat: c.lat, lon: c.lon, radiusM: Math.max(250, Math.round(c.spreadM + 150)), clusterId: c.id });
    set({ decisions: { ...state.decisions, [c.id]: 'BROADCAST' } });
  },

  rejectCluster(c: HazardCluster) {
    set({ decisions: { ...state.decisions, [c.id]: 'REJECTED' } });
    meshBus.log('info', `Sztab odrzucił zgłoszenia „${hazardLabel(c.code)}” jako fałszywy alarm`);
  },

  undoDecision(id: string) {
    const decisions = { ...state.decisions };
    delete decisions[id];
    set({ decisions });
  },

  /** PRIO_2 RESOURCE_UPDATE, payload "<id>:<STATUS>". */
  setResourceStatus(id: string, status: ResourceStatus) {
    const r = state.resources.find((x) => x.id === id);
    if (!r) return;
    meshBus.send(
      { type: MsgType.RESOURCE_UPDATE, senderId: COMMAND_CENTER_ID, lat: r.lat, lon: r.lon, subtype: r.code, payloadText: `${r.id}:${status}` },
      COMMAND_CENTER_ID,
    );
    set({ resources: state.resources.map((x) => (x.id === id ? { ...x, status, updatedAt: Date.now() } : x)) });
    meshBus.log('info', `Sztab zaktualizował zasób: ${r.name}`);
  },

  resetAll() {
    set({ decisions: {}, resources: SEED_RESOURCES, alerts: [], selectedClusterId: null });
  },
};
