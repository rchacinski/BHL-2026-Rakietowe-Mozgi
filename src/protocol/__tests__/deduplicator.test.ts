import { describe, it } from 'node:test';
import { expect } from '../../test/expect';
import {
  clusterHazardReports,
  haversineDistanceMeters,
  SeenPacketCache,
} from '../deduplicator';
import { HazardCode } from '../../shared/contracts';

describe('deduplicator (SeenPacketCache, Haversine, Spatial-Temporal Clustering)', () => {
  it('deduplicates packet IDs and evicts oldest entries when exceeding maxSize', () => {
    const cache = new SeenPacketCache(3);

    expect(cache.add('pkt-1')).toBe(true);
    expect(cache.add('pkt-2')).toBe(true);
    expect(cache.add('pkt-3')).toBe(true);
    expect(cache.size).toBe(3);

    // Duplicate refreshes recency of pkt-1 so pkt-2 becomes oldest
    expect(cache.add('pkt-1')).toBe(false);
    expect(cache.add('pkt-4')).toBe(true);

    expect(cache.size).toBe(3);
    expect(cache.has('pkt-2')).toBe(false);
    expect(cache.has('pkt-1')).toBe(true);
    expect(cache.has('pkt-3')).toBe(true);
    expect(cache.has('pkt-4')).toBe(true);
  });

  it('computes Haversine distance accurately for Warsaw coordinates', () => {
    // Identical points = 0m
    expect(haversineDistanceMeters(52.2206, 21.0102, 52.2206, 21.0102)).toBe(0);

    // Politechnika Warszawska -> Stadion Narodowy (~3.2 km)
    const dist = haversineDistanceMeters(52.2206, 21.0102, 52.2396, 21.0458);
    expect(dist).toBeGreaterThan(3000);
    expect(dist).toBeLessThan(3500);
  });

  it('clusters hazard reports within 250m and 30min and requires unique senderIds for verification', () => {
    const baseTime = 1796500000;

    const clusters = clusterHazardReports([
      // Cluster 1: 3 unique senders within ~100m and 10min -> VERIFIED
      {
        packetId: 'p1',
        senderId: 'AEG-0001-0001',
        hazardCode: HazardCode.FLOOD,
        lat: 52.2206,
        lon: 21.0102,
        timestamp: baseTime,
        description: 'Woda na ulicy',
      },
      {
        packetId: 'p2',
        senderId: 'AEG-0002-0002',
        hazardCode: HazardCode.FLOOD,
        lat: 52.221,
        lon: 21.0105,
        timestamp: baseTime + 120,
        description: 'Zalane skrzyżowanie',
      },
      {
        packetId: 'p3',
        senderId: 'AEG-0003-0003',
        hazardCode: HazardCode.FLOOD,
        lat: 52.2208,
        lon: 21.0108,
        timestamp: baseTime + 300,
        description: 'Nieprzejezdne',
      },
      // Cluster 2: 2 unique senders -> CORROBORATED
      {
        packetId: 'p4',
        senderId: 'AEG-0004-0004',
        hazardCode: HazardCode.FIRE,
        lat: 52.2396,
        lon: 21.0458,
        timestamp: baseTime,
        description: 'Dym przy Stadionie',
      },
      {
        packetId: 'p5',
        senderId: 'AEG-0005-0005',
        hazardCode: HazardCode.FIRE,
        lat: 52.2397,
        lon: 21.046,
        timestamp: baseTime + 60,
        description: 'Pożar kontenera',
      },
      // Cluster 3: 3 reports from the SAME sender -> still UNVERIFIED (anti-spam)
      {
        packetId: 'p6',
        senderId: 'AEG-9999-9999',
        hazardCode: HazardCode.ROAD_BLOCKED,
        lat: 52.2535,
        lon: 21.0338,
        timestamp: baseTime,
        description: 'Blokada 1',
      },
      {
        packetId: 'p7',
        senderId: 'AEG-9999-9999',
        hazardCode: HazardCode.ROAD_BLOCKED,
        lat: 52.2535,
        lon: 21.0338,
        timestamp: baseTime + 10,
        description: 'Blokada 2',
      },
      {
        packetId: 'p8',
        senderId: 'AEG-9999-9999',
        hazardCode: HazardCode.ROAD_BLOCKED,
        lat: 52.2535,
        lon: 21.0338,
        timestamp: baseTime + 20,
        description: 'Blokada 3',
      },
      // Cluster 4: same location/type as Cluster 1, but >30 min later -> separate UNVERIFIED cluster
      {
        packetId: 'p9',
        senderId: 'AEG-0007-0007',
        hazardCode: HazardCode.FLOOD,
        lat: 52.2206,
        lon: 21.0102,
        timestamp: baseTime + 300 + 1801,
        description: 'Nowe zalanie',
      },
    ]);

    expect(clusters).toHaveLength(4);
    expect(clusters[0].confidence).toBe('VERIFIED');
    expect(clusters[0].statusLabelPl).toBe('POTWIERDZONE ZAGROŻENIE');
    expect(clusters[0].uniqueSenderIds).toHaveLength(3);

    expect(clusters[1].confidence).toBe('CORROBORATED');
    expect(clusters[1].statusLabelPl).toBe('PRAWDOPODOBNE');

    expect(clusters[2].confidence).toBe('UNVERIFIED');
    expect(clusters[2].statusLabelPl).toBe('NIEZWERYFIKOWANE');
    expect(clusters[2].reports).toHaveLength(3);
    expect(clusters[2].uniqueSenderIds).toHaveLength(1);

    expect(clusters[3].confidence).toBe('UNVERIFIED');
  });
});
