// Smart Triage & Deduplication Engine — spatial-temporal clustering of citizen HAZARD_REPORTs.
//
// Rule (SPEC §4 / workload Agent 4):
//   same HazardCode  AND  ≤ 250 m from the cluster centroid  AND  ≤ 30 min from the cluster's last report
//   1 unique sender  → NIEZWERYFIKOWANE
//   2 unique senders → PRAWDOPODOBNE
//   3+ unique senders→ POTWIERDZONE (auto-verified)
// Confidence counts UNIQUE Sender_IDs (cryptographic identities), so one panicking user who
// spams 10 reports cannot promote an incident on their own.

import { type DecodedPacket, HazardCode, MsgType } from '../../shared/contracts';
import { haversineMeters } from '../visualizer/geo';

export const CLUSTER_RADIUS_M = 250;
export const CLUSTER_WINDOW_S = 30 * 60;

export type Confidence = 'NIEZWERYFIKOWANE' | 'PRAWDOPODOBNE' | 'POTWIERDZONE';

export interface ReportInput {
  packet: DecodedPacket;
  receivedAt: number;
  hopCount: number;
}

export interface HazardCluster {
  id: string;
  code: HazardCode;
  lat: number;
  lon: number;
  spreadM: number;
  reports: ReportInput[];
  uniqueSenders: string[];
  firstTs: number;
  lastTs: number;
  confidence: Confidence;
  /** 0..1, saturating with unique corroborating identities */
  score: number;
  notes: string[];
  avgHops: number;
}

export function confidenceFor(uniqueSenders: number): Confidence {
  if (uniqueSenders >= 3) return 'POTWIERDZONE';
  if (uniqueSenders === 2) return 'PRAWDOPODOBNE';
  return 'NIEZWERYFIKOWANE';
}

export function clusterReports(inputs: ReportInput[]): HazardCluster[] {
  const seen = new Set<string>();
  const reports = inputs
    .filter((r) => r.packet.type === MsgType.HAZARD_REPORT)
    .filter((r) => (seen.has(r.packet.packetId) ? false : (seen.add(r.packet.packetId), true)))
    .sort((a, b) => a.packet.timestamp - b.packet.timestamp);

  const clusters: HazardCluster[] = [];
  for (const r of reports) {
    const p = r.packet;
    let best: HazardCluster | null = null;
    let bestD = Infinity;
    for (const c of clusters) {
      if (c.code !== p.subtype) continue;
      if (p.timestamp - c.lastTs > CLUSTER_WINDOW_S) continue;
      const d = haversineMeters(c.lat, c.lon, p.lat, p.lon);
      if (d <= CLUSTER_RADIUS_M && d < bestD) {
        best = c;
        bestD = d;
      }
    }
    if (!best) {
      best = {
        id: p.packetId,
        code: p.subtype as HazardCode,
        lat: p.lat,
        lon: p.lon,
        spreadM: 0,
        reports: [],
        uniqueSenders: [],
        firstTs: p.timestamp,
        lastTs: p.timestamp,
        confidence: 'NIEZWERYFIKOWANE',
        score: 0,
        notes: [],
        avgHops: 0,
      };
      clusters.push(best);
    }
    best.reports.push(r);
    const n = best.reports.length;
    best.lat = best.reports.reduce((s, x) => s + x.packet.lat, 0) / n;
    best.lon = best.reports.reduce((s, x) => s + x.packet.lon, 0) / n;
    best.lastTs = Math.max(best.lastTs, p.timestamp);
    if (!best.uniqueSenders.includes(p.senderId)) best.uniqueSenders.push(p.senderId);
    if (p.payloadText && !best.notes.includes(p.payloadText)) best.notes.push(p.payloadText);
  }

  for (const c of clusters) {
    c.spreadM = Math.max(0, ...c.reports.map((r) => haversineMeters(c.lat, c.lon, r.packet.lat, r.packet.lon)));
    c.confidence = confidenceFor(c.uniqueSenders.length);
    c.score = 1 - 0.45 ** c.uniqueSenders.length;
    c.avgHops = c.reports.reduce((s, r) => s + r.hopCount, 0) / c.reports.length;
  }

  const rank: Record<Confidence, number> = { POTWIERDZONE: 0, PRAWDOPODOBNE: 1, NIEZWERYFIKOWANE: 2 };
  return clusters.sort((a, b) => rank[a.confidence] - rank[b.confidence] || b.lastTs - a.lastTs);
}

export const CONFIDENCE_STYLE: Record<Confidence, { color: string; bg: string; label: string }> = {
  POTWIERDZONE: { color: '#ef4444', bg: 'bg-red-600 text-white', label: 'Potwierdzone' },
  PRAWDOPODOBNE: { color: '#f59e0b', bg: 'bg-amber-500 text-black', label: 'Prawdopodobne' },
  NIEZWERYFIKOWANE: { color: '#94a3b8', bg: 'bg-slate-700 text-slate-100', label: 'Niepotwierdzone' },
};
