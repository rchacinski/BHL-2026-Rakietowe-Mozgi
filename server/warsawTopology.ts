import type { NodeType } from '../src/network/meshProtocol';
import { COMMAND_CENTER_ID as SHARED_CC_ID, DEMO_NODES } from '../src/components/visualizer/demoTopology';

export interface SeedNode {
  id: string;
  label: string;
  type: NodeType;
  lat: number;
  lon: number;
}

/**
 * ONE topology for the whole project (merge decision): the server seeds exactly the nodes of
 * `src/components/visualizer/demoTopology.ts` (Agent 4), so the in-browser simulator and this
 * router show the same graph, the same IDs on the Kill Switch buttons and the same jury scenario:
 *
 *  - a regular grid: 10 LoRa gateways in a 5 km hex lattice (GW-SRD, GW-MOK, GW-URS, …),
 *    ~130 citizen phones in a 1.4 km square lattice (BLE to the 4 nearest phones) + Command Center CC-WAW.
 *  - Normal path from Wierzbno: phone → GW-MOK → GW-SRD → CC.
 *  - KILL GW-MOK: traffic reroutes over the BLE phone lattice along Puławska
 *    (Wierzbno → Dolny Mokotów → Pl. Unii) → GW-SRD → CC.
 *  - With every gateway down, far districts (Ursynów) need more phone hops than TTL 5 allows —
 *    Store-and-Forward / TTL limits become visible.
 *
 * IDs are ≤ 6 ASCII chars or `AEG-XXXX-XXXX`, so they survive the 6-byte Sender_ID field losslessly.
 */
export const COMMAND_CENTER_ID = SHARED_CC_ID;

export const WARSAW_SEED_NODES: SeedNode[] = DEMO_NODES.map(({ id, label, type, lat, lon }) => ({ id, label, type, lat, lon }));

/** Default position for citizen phones that register without coordinates (Wierzbno, next to "my phone"). */
export const DEFAULT_PHONE_POSITION = { lat: 52.1868, lon: 21.0262, jitterDeg: 0.0008 };
