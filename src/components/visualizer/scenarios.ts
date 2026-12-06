// Prezentacja w symulatorze: jedna paczka w zwolnionym tempie — do Sztabu albo do znajomego.

import nacl from 'tweetnacl';
import naclUtil from 'tweetnacl-util';
import { HazardCode, MsgType } from '../../shared/contracts';
import { createDemoIdentity } from '../../protocol/crypto';
import { DEMO_CONTACT_SEEDS } from '../../db/offlineStore';
import { meshBus } from './meshBus';

const jitter = (v: number, m = 0.0012) => v + (Math.random() - 0.5) * m;

/** Zgłoszenie zagrożenia z danego telefonu (to samo robi aplikacja obywatela). */
export function sendHazardFrom(nodeId: string, code: HazardCode, note: string) {
  const n = meshBus.nodeById(nodeId);
  if (!n) return;
  meshBus.send(
    { type: MsgType.HAZARD_REPORT, senderId: n.id, lat: jitter(n.lat), lon: jitter(n.lon), subtype: code, payloadText: note },
    n.id,
  );
}

/** Telefon na południu miasta (Ursynów) — długa droga do Sztabu na Żoliborzu. */
export const FAR_PHONE_ID = 'AEG-7F9A-3C12';

/** Znajoma demo (Anna): dom przy Politechnice, praca w szpitalu na Banacha. */
const FRIEND = DEMO_CONTACT_SEEDS[0];
export const FRIEND_NAME = FRIEND.name.split(' (')[0];

export type PacketDemo = 'report' | 'dm';

/**
 * Jedna paczka w zwolnionym tempie z wybranego telefonu:
 *  - `report` → zgłoszenie do Sztabu (Bluetooth do najbliższej bramy, dalej LoRa),
 *  - `dm` → wiadomość do znajomej; bramy szukają jej wg miejsc (dom/szkoła/praca) i pory dnia.
 */
export function sendSinglePacket(kind: PacketDemo, fromNodeId = FAR_PHONE_ID) {
  const n = meshBus.nodeById(fromNodeId);
  if (!n) return;
  if (!n.online) meshBus.setNodeOnline(n.id, true);
  meshBus.setSlowMotion(true);
  if (kind === 'report') {
    meshBus.log('info', `Prezentacja: zgłoszenie z „${n.label}” do Sztabu`);
    sendHazardFrom(n.id, HazardCode.FIRE, 'Pożar śmietnika');
    return;
  }
  const friend = createDemoIdentity(FRIEND.seed);
  meshBus.log('info', `Prezentacja: wiadomość z „${n.label}” do: ${FRIEND_NAME}`);
  meshBus.send(
    {
      type: MsgType.P2P_DM,
      senderId: n.id,
      targetId: friend.senderId,
      lat: n.lat,
      lon: n.lon,
      subtype: 0,
      // 24 B nonce + 16 B MAC + szyfrogram — przekaźniki nie znają klucza
      payloadText: naclUtil.encodeBase64(nacl.randomBytes(24 + 16 + 28)),
    },
    n.id,
  );
}

/** Przywraca wszystkie węzły po awariach. */
export function restoreAllNodes() {
  for (const n of meshBus.state.nodes) if (!n.online) meshBus.setNodeOnline(n.id, true);
}
