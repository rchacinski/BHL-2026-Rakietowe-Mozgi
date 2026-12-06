// Demo peers — the two pre-seeded "friends" (Agent 1's deterministic demo contacts) live on real
// phone nodes of the demo topology and behave like real devices:
//   • they receive the citizen's DM only when the mesh actually delivers it to their node,
//   • decrypt it with THEIR secret key (relays only ever saw ciphertext),
//   • send an ACK back through the mesh (→ "Dostarczono (ACK)" in the chat),
//   • and answer with an encrypted reply.
// This makes the E2EE + store-and-forward story demonstrable on a single laptop.

import { MsgType, Priority } from '../../shared/contracts';
import { createDemoIdentity, decryptP2PMessage, encryptP2PMessage, getOrCreateIdentity, isFriendRequest, type OmniNodeIdentity } from '../../protocol/crypto';
import { DEMO_CONTACT_SEEDS } from '../../db/offlineStore';
import { meshBus } from '../visualizer/meshBus';
import { DEMO_NODES } from '../visualizer/demoTopology';
import type { Place } from '../../network/routing';

interface Peer {
  name: string;
  nodeId: string;
  identity: OmniNodeIdentity;
}

const REPLY_DELAY_MS = 1800;

let started = false;

export function startDemoPeers(): void {
  if (started) return;
  started = true;

  const peers: Peer[] = DEMO_CONTACT_SEEDS.map((p) => ({ name: p.name.split(' (')[0], nodeId: p.nodeId, identity: createDemoIdentity(p.seed) }));
  const handled = new Set<string>();
  const me = getOrCreateIdentity();

  // Znajomi demo też mają swoje miejsca: dom = tam, gdzie stoi ich telefon, praca — gdzie indziej.
  const WORK: Record<string, Place> = {
    'AEG-B8E2-6A35': { kind: 'work', label: 'Szpital, ul. Banacha 1a', lat: 52.2101, lon: 20.9856 },
    'AEG-4E8F-0B93': { kind: 'work', label: 'Punkt wolontariuszy, Pl. Unii', lat: 52.2105, lon: 21.0175 },
  };
  for (const peer of peers) {
    const n = DEMO_NODES.find((x) => x.id === peer.nodeId);
    if (!n) continue;
    const places: Place[] = [{ kind: 'home', label: n.label, lat: n.lat, lon: n.lon }];
    if (WORK[peer.nodeId]) places.push(WORK[peer.nodeId]);
    meshBus.registerUser(peer.identity.senderId, peer.nodeId, places);
  }

  meshBus.subscribe(() => {
    for (const peer of peers) {
      const inbox = meshBus.state.deliveries[peer.nodeId];
      if (!inbox) continue;
      for (const d of inbox) {
        const p = d.frame.packet;
        // Odpowiadają tylko obywatelowi (prezentacja w symulatorze wysyła losowy szyfrogram z innych telefonów).
        if (p.type !== MsgType.P2P_DM || p.targetId !== peer.identity.senderId || p.senderId !== me.senderId) continue;
        if (isFriendRequest(p.payloadText)) continue; // demo-znajomi już są na liście
        const key = `${peer.nodeId}:${p.packetId}`;
        if (handled.has(key)) continue;
        handled.add(key);

        // In the demo the peer has scanned the citizen's QR code, so it knows the citizen's key.
        const senderKey = p.senderId === me.senderId ? me.boxPublicKeyBase64 : null;
        const text = senderKey ? decryptP2PMessage(p.payloadText, senderKey, peer.identity.boxSecretKey) : null;
        meshBus.log(
          'ok',
          text !== null
            ? `${peer.name} odczytał(a) Twoją wiadomość (${d.hopCount} przesk.) — po drodze nikt nie mógł jej przeczytać`
            : `${peer.name} dostał(a) zaszyfrowaną wiadomość, ale nie ma Cię w kontaktach — nie może jej odczytać`,
        );
        const node = meshBus.nodeById(peer.nodeId);
        meshBus.send(
          {
            type: MsgType.ACK,
            priority: Priority.LOW,
            senderId: peer.identity.senderId,
            targetId: p.senderId,
            lat: node?.lat ?? p.lat,
            lon: node?.lon ?? p.lon,
            subtype: 0,
            payloadText: p.packetId,
          },
          peer.nodeId,
        );
        if (text !== null && senderKey) {
          window.setTimeout(() => {
            const reply = `Dotarło przez mesh: „${text.slice(0, 40)}”. U mnie OK, idę do punktu wody W1.`;
            const cipher = encryptP2PMessage(reply, senderKey, peer.identity.boxSecretKey);
            meshBus.send(
              { type: MsgType.P2P_DM, senderId: peer.identity.senderId, targetId: p.senderId, lat: node?.lat ?? p.lat, lon: node?.lon ?? p.lon, subtype: 0, payloadText: cipher },
              peer.nodeId,
            );
          }, REPLY_DELAY_MS);
        }
      }
    }
  });
}
