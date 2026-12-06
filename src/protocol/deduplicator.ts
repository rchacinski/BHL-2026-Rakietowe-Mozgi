import { HazardCode } from '../shared/contracts';

/**
 * Maximum number of packet IDs kept in LRU deduplication memory (~160 KB RAM).
 */
export const MAX_SEEN_PACKETS = 5000;

/**
 * Bounded LRU cache of seen packet IDs for loop prevention in Delay-Tolerant Mesh routing.
 */
export class SeenPacketCache {
  private readonly cache = new Map<string, number>();
  private readonly maxSize: number;

  constructor(maxSize = MAX_SEEN_PACKETS) {
    if (maxSize < 1) {
      throw new RangeError('SeenPacketCache maxSize must be >= 1');
    }
    this.maxSize = maxSize;
  }

  has(packetId: string): boolean {
    return this.cache.has(packetId);
  }

  /**
   * Records a packetId. Returns false if already seen (refreshing LRU recency),
   * or true if newly inserted (evicting the oldest entry if capacity is exceeded).
   */
  add(packetId: string): boolean {
    if (this.cache.has(packetId)) {
      // Refresh recency in Map insertion order
      this.cache.delete(packetId);
      this.cache.set(packetId, Date.now());
      return false;
    }

    this.cache.set(packetId, Date.now());
    while (this.cache.size > this.maxSize) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
    return true;
  }

  get size(): number {
    return this.cache.size;
  }

  clear(): void {
    this.cache.clear();
  }
}

const EARTH_RADIUS_METERS = 6_371_000;

/**
 * Computes great-circle distance in meters between two WGS84 coordinates.
 */
export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

export interface HazardReportInput {
  packetId: string;
  senderId: string;
  hazardCode: HazardCode;
  lat: number;
  lon: number;
  timestamp: number;
  description: string;
}

export type ClusterConfidence = 'UNVERIFIED' | 'CORROBORATED' | 'VERIFIED';

export interface HazardCluster {
  clusterId: string;
  hazardCode: HazardCode;
  lat: number;
  lon: number;
  firstSeen: number;
  lastSeen: number;
  reports: HazardReportInput[];
  uniqueSenderIds: string[];
  confidence: ClusterConfidence;
  statusLabelPl: 'NIEZWERYFIKOWANE' | 'PRAWDOPODOBNE' | 'POTWIERDZONE ZAGROŻENIE';
}

export interface ClusterOptions {
  radiusMeters?: number;
  windowSeconds?: number;
}

function getClusterConfidence(uniqueSenderCount: number): {
  confidence: ClusterConfidence;
  statusLabelPl: HazardCluster['statusLabelPl'];
} {
  if (uniqueSenderCount >= 3) {
    return {
      confidence: 'VERIFIED',
      statusLabelPl: 'POTWIERDZONE ZAGROŻENIE',
    };
  }
  if (uniqueSenderCount === 2) {
    return {
      confidence: 'CORROBORATED',
      statusLabelPl: 'PRAWDOPODOBNE',
    };
  }
  return {
    confidence: 'UNVERIFIED',
    statusLabelPl: 'NIEZWERYFIKOWANE',
  };
}

/**
 * Groups incoming HAZARD_REPORT packets by identical HazardCode within a spatial radius
 * (default 250m) and temporal window (default 30 min = 1800s).
 *
 * Confidence is strictly derived from the number of UNIQUE senderIds in the cluster
 * so a single sender cannot self-verify an incident by spamming duplicate reports.
 */
export function clusterHazardReports(
  reports: HazardReportInput[],
  options: ClusterOptions = {}
): HazardCluster[] {
  const radiusMeters = options.radiusMeters ?? 250;
  const windowSeconds = options.windowSeconds ?? 1800;

  const sorted = [...reports].sort((a, b) => a.timestamp - b.timestamp);
  const clusters: HazardCluster[] = [];

  for (const report of sorted) {
    let matched: HazardCluster | undefined;

    for (const cluster of clusters) {
      if (cluster.hazardCode !== report.hazardCode) {
        continue;
      }
      if (Math.abs(report.timestamp - cluster.lastSeen) > windowSeconds) {
        continue;
      }
      const dist = haversineDistanceMeters(
        cluster.lat,
        cluster.lon,
        report.lat,
        report.lon
      );
      if (dist <= radiusMeters) {
        matched = cluster;
        break;
      }
    }

    if (matched) {
      const prevCount = matched.reports.length;
      matched.reports.push(report);
      // Incremental centroid update
      matched.lat = (matched.lat * prevCount + report.lat) / (prevCount + 1);
      matched.lon = (matched.lon * prevCount + report.lon) / (prevCount + 1);
      matched.firstSeen = Math.min(matched.firstSeen, report.timestamp);
      matched.lastSeen = Math.max(matched.lastSeen, report.timestamp);
      if (!matched.uniqueSenderIds.includes(report.senderId)) {
        matched.uniqueSenderIds.push(report.senderId);
      }
      const status = getClusterConfidence(matched.uniqueSenderIds.length);
      matched.confidence = status.confidence;
      matched.statusLabelPl = status.statusLabelPl;
    } else {
      const status = getClusterConfidence(1);
      clusters.push({
        clusterId: `CLU-${report.packetId}`,
        hazardCode: report.hazardCode,
        lat: report.lat,
        lon: report.lon,
        firstSeen: report.timestamp,
        lastSeen: report.timestamp,
        reports: [report],
        uniqueSenderIds: [report.senderId],
        confidence: status.confidence,
        statusLabelPl: status.statusLabelPl,
      });
    }
  }

  return clusters;
}
