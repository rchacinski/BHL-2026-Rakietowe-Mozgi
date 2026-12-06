// Citizen bridge — wires Agent 3's CitizenView (UI) to the rest of the system:
//   • identity + E2EE         → Agent 1  src/protocol/crypto.ts
//   • persistence / dedup     → Agent 1  src/db/offlineStore.ts (Dexie / IndexedDB)
//   • transport               → meshBus (Agent 4): local in-browser simulator OR Agent 2's router
//
// Added during the merge: Agent 3's view was built with an optional `bridge` prop and ran on
// local mock state when it was missing; the shell rendered it without props, so reports, DMs and
// alerts never reached the mesh. This hook supplies that prop.
//
// "This phone" = meshBus.state.myNodeId (the green ring on the mesh graph). Packets are injected
// at that node, and everything delivered to that node is processed here.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MsgType, Priority, type DecodedPacket, type HazardCode } from '../../shared/contracts';
import { MAX_DM_PLAINTEXT } from '../../shared/protocolLimits';
import { decodeFriendRequest, decryptP2PMessage, encodeFriendRequest, encryptP2PMessage, getOrCreateIdentity, isFriendRequest } from '../../protocol/crypto';
import {
  addContact,
  db,
  getActiveGlobalAlerts,
  getActiveResources,
  getAllReports,
  getContacts,
  saveIncomingPacket,
  seedInitialWarsawData,
  type StoredContact,
  type StoredMessage,
  type StoredReport,
  type StoredResource,
} from '../../db/offlineStore';
import type {
  CitizenBridge,
  CitizenIdentity,
  GeoPoint,
  GlobalAlertItem,
  HazardPin,
  MeshLinkStatus,
  P2PChatMessage,
  PendingFriendRequest,
  ResourcePin,
  TrustedContact,
} from '../citizen/types';
import { truncateUtf8 } from '../visualizer/frameCodec';
import { meshBus, useMesh } from '../visualizer/meshBus';
import { usePlaces } from '../citizen/places';
import { haversineMeters } from '../visualizer/geo';
import { useSession } from './session';

/** Alerts older than this no longer show the red banner (they stay on the map as verified zones). */
const ALERT_BANNER_MAX_AGE_S = 6 * 3600;
/** The frame carries no radius for alerts (contract has none) — default zone size. */
const DEFAULT_ALERT_RADIUS_M = 600;

interface DbSnapshot {
  resources: StoredResource[];
  contacts: StoredContact[];
  reports: StoredReport[];
  alerts: StoredMessage[];
  dms: StoredMessage[];
}

const EMPTY: DbSnapshot = { resources: [], contacts: [], reports: [], alerts: [], dms: [] };

async function loadAll(): Promise<DbSnapshot> {
  const [resources, contacts, reports, alerts, dms] = await Promise.all([
    getActiveResources(true),
    getContacts(),
    getAllReports(),
    getActiveGlobalAlerts(),
    db.messages.where('type').equals(MsgType.P2P_DM).toArray(),
  ]);
  return { resources, contacts, reports, alerts, dms };
}

/* ------------------------------------------------ zaproszenia do znajomych (localStorage) */

const FRIENDS_KEY = 'aegis-friend-requests';
interface FriendStore {
  pending: PendingFriendRequest[];
  /** Packet_ID zaproszeń już obsłużonych (router dosyła zaległe paczki po ponownym połączeniu). */
  handled: string[];
}
function loadFriendStore(): FriendStore {
  try {
    const s = JSON.parse(localStorage.getItem(FRIENDS_KEY) ?? '') as FriendStore;
    return { pending: Array.isArray(s.pending) ? s.pending : [], handled: Array.isArray(s.handled) ? s.handled : [] };
  } catch {
    return { pending: [], handled: [] };
  }
}
function saveFriendStore(s: FriendStore) {
  localStorage.setItem(FRIENDS_KEY, JSON.stringify({ pending: s.pending, handled: s.handled.slice(-300) }));
}

function splitAlertText(text: string): { title: string; instructions: string } {
  const m = /^(.+?[.!:])\s+(.+)$/s.exec(text.trim());
  return m ? { title: m[1], instructions: m[2] } : { title: text.trim(), instructions: '' };
}

export function useCitizenBridge(): CitizenBridge {
  const me = useMemo(() => getOrCreateIdentity(), []);
  const identity: CitizenIdentity = useMemo(
    () => ({
      senderId: me.senderId,
      displayName: 'Obywatel (to urządzenie)',
      boxPublicKey: me.boxPublicKeyBase64,
      signPublicKey: me.signPublicKeyBase64,
    }),
    [me],
  );

  const myNodeId = useMesh((s) => s.myNodeId);
  const myNode = useMesh((s) => s.nodes.find((n) => n.id === s.myNodeId));
  const links = useMesh((s) => s.links);
  const backendStatus = useMesh((s) => s.backendStatus);
  const inbox = useMesh((s) => s.deliveries[s.myNodeId]);
  const routeTree = useMesh((s) => s.routeTree);

  // Prawdziwa pozycja z GPS telefonu (wymaga https); bez GPS — pozycja węzła w symulacji.
  const [gps, setGps] = useState<GeoPoint | null>(null);
  useEffect(() => {
    if (!window.isSecureContext || !navigator.geolocation) return;
    const id = navigator.geolocation.watchPosition(
      (p) => setGps({ lat: p.coords.latitude, lon: p.coords.longitude }),
      () => undefined,
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, []);
  // Telefon w sieci jest tam, gdzie użytkownik (przesuwamy węzeł, gdy zmiana > 30 m).
  useEffect(() => {
    if (!gps || !myNode) return;
    if (haversineMeters(gps.lat, gps.lon, myNode.lat, myNode.lon) > 30) meshBus.moveNode(myNodeId, gps.lat, gps.lon);
  }, [gps, myNodeId, myNode?.lat, myNode?.lon]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ten telefon = własny węzeł w sieci (ID = identyfikator użytkownika), na pozycji z GPS albo
  // w domu. Bez tego wszystkie telefony byłyby jednym węzłem i wiadomości między nimi nie szły.
  const places = usePlaces();
  const session = useSession();
  const home = places.find((p) => p.kind === 'home');
  useEffect(() => {
    const pos = gps ?? home ?? { lat: 52.2297, lon: 21.0122 };
    meshBus.attachDevice({ id: me.senderId, label: `Telefon · ${session?.name?.trim() || me.senderId}`, lat: pos.lat, lon: pos.lon });
  }, [me.senderId, session?.name, gps, home]);
  useEffect(() => () => meshBus.detachDevice(), []);

  // Rejestracja miejsc (dom/szkoła/praca) — wg nich bramy LoRa doręczają wiadomości do tej osoby.
  useEffect(() => {
    meshBus.registerUser(me.senderId, myNodeId, places);
  }, [me.senderId, myNodeId, places]);

  const [data, setData] = useState<DbSnapshot>(EMPTY);
  const [rejectedAlert, setRejectedAlert] = useState<CitizenBridge['rejectedAlert']>(null);
  const [friends, setFriends] = useState<FriendStore>(loadFriendStore);
  const updateFriends = useCallback((fn: (s: FriendStore) => FriendStore) => {
    setFriends((prev) => {
      const next = fn(prev);
      saveFriendStore(next);
      return next;
    });
  }, []);
  const processed = useRef(new Set<string>());
  const contactsRef = useRef<StoredContact[]>([]);
  contactsRef.current = data.contacts;

  const refresh = useCallback(async () => {
    try {
      setData(await loadAll());
    } catch (e) {
      console.warn('[citizen-bridge] IndexedDB unavailable', e);
    }
  }, []);

  useEffect(() => {
    void seedInitialWarsawData().then(refresh, refresh);
  }, [refresh]);

  /* ------------------------------------------------ packets delivered to MY phone */

  useEffect(() => {
    if (!inbox?.length) return;
    const fresh = inbox.filter((d) => !processed.current.has(`${myNodeId}:${d.frame.packet.packetId}`)).reverse();
    if (!fresh.length) return;
    for (const d of fresh) processed.current.add(`${myNodeId}:${d.frame.packet.packetId}`);

    void (async () => {
      let changed = false;
      for (const d of fresh) {
        const p: DecodedPacket = d.frame.packet;
        switch (p.type) {
          case MsgType.GLOBAL_ALERT: {
            if (d.verified === true) {
              changed = (await saveIncomingPacket({ ...p, isVerifiedSignature: true })) || changed;
            } else {
              // Fail-closed: shown as BLOCKED, never as an alert.
              setRejectedAlert({ packetId: p.packetId, text: p.payloadText, at: Date.now() });
              meshBus.log('crit', 'Twój telefon odrzucił fałszywy alert — podpis nie pochodzi od Sztabu');
            }
            break;
          }
          case MsgType.RESOURCE_UPDATE:
            changed = (await saveIncomingPacket({ ...p, isVerifiedSignature: d.verified === true })) || changed;
            break;
          case MsgType.HAZARD_REPORT:
            changed = (await saveIncomingPacket(p)) || changed;
            break;
          case MsgType.P2P_DM: {
            if (p.targetId !== me.senderId) break; // flooded DMs for other people: ciphertext only, ignore
            // Zaproszenie do znajomych (ktoś zeskanował mój kod QR) → okienko Potwierdź / Odrzuć.
            if (isFriendRequest(p.payloadText)) {
              const fr = decodeFriendRequest(p.payloadText, p.senderId, me.boxSecretKey);
              if (!fr) {
                meshBus.log('warn', 'Odrzucono zaproszenie do znajomych — ID nadawcy nie pasuje do jego klucza');
                break;
              }
              const known = contactsRef.current.some((c) => c.id === fr.senderId);
              updateFriends((s) => {
                if (s.handled.includes(p.packetId)) return s;
                const handled = [...s.handled, p.packetId];
                if (known) return { ...s, handled };
                const pending = s.pending.filter((r) => r.senderId !== fr.senderId);
                pending.push({ ...fr, name: fr.name || fr.senderId, packetId: p.packetId, receivedAt: Date.now() });
                return { pending, handled };
              });
              break;
            }
            const isNew = await saveIncomingPacket(p);
            if (!isNew) break;
            const contact = contactsRef.current.find((c) => c.id === p.senderId);
            const plaintext = contact ? decryptP2PMessage(p.payloadText, contact.boxPublicKeyBase64, me.boxSecretKey) : null;
            if (plaintext !== null) await db.messages.where('packetId').equals(p.packetId).modify({ plaintext });
            // Delivery receipt back to the sender, through the mesh.
            meshBus.send(
              {
                type: MsgType.ACK,
                priority: Priority.LOW,
                senderId: me.senderId,
                targetId: p.senderId,
                lat: myNode?.lat ?? p.lat,
                lon: myNode?.lon ?? p.lon,
                subtype: 0,
                payloadText: p.packetId,
              },
              myNodeId,
            );
            changed = true;
            break;
          }
          case MsgType.ACK:
            if (p.targetId === me.senderId) changed = (await saveIncomingPacket(p)) || changed;
            break;
        }
      }
      if (changed) await refresh();
    })();
  }, [inbox, myNodeId, me, myNode?.lat, myNode?.lon, refresh, updateFriends]);

  /* ---------------------------------------------------------------- actions */

  const onSendHazardReport = useCallback(
    async (r: { code: HazardCode; note: string; lat: number; lon: number }) => {
      // Zagrożenie można zgłosić tylko z miejsca, w którym telefon faktycznie jest:
      // pozycja z GPS, a bez GPS — pozycja własnego węzła. Współrzędne z UI są ignorowane.
      const here = gps ?? (myNode ? { lat: myNode.lat, lon: myNode.lon } : { lat: r.lat, lon: r.lon });
      const frame = meshBus.send(
        { type: MsgType.HAZARD_REPORT, senderId: me.senderId, lat: here.lat, lon: here.lon, subtype: r.code, payloadText: r.note },
        myNodeId,
      );
      await saveIncomingPacket(frame.packet);
      await refresh();
      return frame.packet;
    },
    [me, myNodeId, refresh, gps, myNode],
  );

  const onSendP2PMessage = useCallback(
    async (m: { contact: TrustedContact; text: string; lat: number; lon: number }) => {
      const text = truncateUtf8(m.text, MAX_DM_PLAINTEXT);
      let cipher: string;
      try {
        cipher = encryptP2PMessage(text, m.contact.boxPublicKey, me.boxSecretKey);
      } catch {
        meshBus.log('warn', `Nie można zaszyfrować wiadomości do ${m.contact.id} — brak poprawnego klucza publicznego`);
        return;
      }
      const frame = meshBus.send(
        { type: MsgType.P2P_DM, senderId: me.senderId, targetId: m.contact.id, lat: m.lat, lon: m.lon, subtype: 0, payloadText: cipher },
        myNodeId,
      );
      await db.messages.add({
        packetId: frame.packet.packetId,
        senderId: me.senderId,
        targetId: m.contact.id,
        type: MsgType.P2P_DM,
        priority: frame.packet.priority,
        timestamp: frame.packet.timestamp,
        payloadText: cipher,
        plaintext: text,
        direction: 'OUTGOING',
        status: 'QUEUED',
      });
      await db.seenPacketIds.put({ packetId: frame.packet.packetId, seenAt: Date.now() });
      await refresh();
    },
    [me, myNodeId, refresh],
  );

  const onAddContact = useCallback(
    async (c: TrustedContact) => {
      await addContact({ id: c.id, name: c.name, boxPublicKeyBase64: c.boxPublicKey });
      // Druga osoba dostaje zaproszenie (Potwierdź / Odrzuć) — z moim imieniem i kluczem.
      try {
        meshBus.send(
          {
            type: MsgType.P2P_DM,
            senderId: me.senderId,
            targetId: c.id,
            lat: myNode?.lat ?? 0,
            lon: myNode?.lon ?? 0,
            subtype: 0,
            payloadText: encodeFriendRequest(session?.name?.trim() || 'Znajomy', c.boxPublicKey, me),
          },
          myNodeId,
        );
      } catch {
        meshBus.log('warn', `Nie udało się wysłać zaproszenia do ${c.id}`);
      }
      // Jeśli ta osoba wcześniej zaprosiła mnie — sprawa załatwiona.
      updateFriends((s) => ({ ...s, pending: s.pending.filter((r) => r.senderId !== c.id) }));
      await refresh();
    },
    [refresh, me, myNode?.lat, myNode?.lon, myNodeId, session?.name, updateFriends],
  );

  const onAcceptFriend = useCallback(
    async (senderId: string) => {
      const req = friends.pending.find((r) => r.senderId === senderId);
      if (!req) return;
      await addContact({ id: req.senderId, name: req.name, boxPublicKeyBase64: req.boxPublicKey });
      // Wiadomości od tej osoby, które przyszły przed akceptacją, da się teraz odczytać.
      const earlier = await db.messages.where('senderId').equals(req.senderId).toArray();
      for (const m of earlier) {
        if (m.type !== MsgType.P2P_DM || m.plaintext) continue;
        const plaintext = decryptP2PMessage(m.payloadText, req.boxPublicKey, me.boxSecretKey);
        if (plaintext !== null) await db.messages.where('packetId').equals(m.packetId).modify({ plaintext });
      }
      updateFriends((s) => ({ ...s, pending: s.pending.filter((r) => r.senderId !== senderId) }));
      meshBus.log('ok', `Dodano do znajomych: ${req.name}`);
      await refresh();
    },
    [friends.pending, me, refresh, updateFriends],
  );

  const onRejectFriend = useCallback(
    (senderId: string) => updateFriends((s) => ({ ...s, pending: s.pending.filter((r) => r.senderId !== senderId) })),
    [updateFriends],
  );

  const onChangeLocation = useCallback((loc: GeoPoint) => meshBus.moveNode(myNodeId, loc.lat, loc.lon), [myNodeId]);

  /* --------------------------------------------------------- view mapping */

  const resources: ResourcePin[] = useMemo(
    () =>
      data.resources.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        description: r.status === 'LOW' ? `NISKI STAN · ${r.capacityLabel}` : r.capacityLabel,
        lat: r.lat,
        lon: r.lon,
        status: r.status === 'DEPLETED' ? 'WYCZERPANY' : 'AKTYWNY',
        updatedAt: r.updatedAt,
      })),
    [data.resources],
  );

  const hazards: HazardPin[] = useMemo(
    () => [
      ...data.alerts.map((a) => ({
        id: `alert-${a.packetId}`,
        packetId: a.packetId,
        code: (a.subtype ?? 1) as HazardCode,
        note: a.payloadText,
        lat: a.lat ?? 0,
        lon: a.lon ?? 0,
        senderId: a.senderId,
        timestamp: a.timestamp,
        verified: true,
        radiusMeters: DEFAULT_ALERT_RADIUS_M,
      })),
      ...data.reports.map((r) => ({
        id: r.packetId,
        packetId: r.packetId,
        code: r.hazardCode,
        note: r.description,
        lat: r.lat,
        lon: r.lon,
        senderId: r.senderId,
        timestamp: r.timestamp,
        verified: r.status === 'VERIFIED',
        radiusMeters: 250,
      })),
    ],
    [data.alerts, data.reports],
  );

  const activeAlert: GlobalAlertItem | null = useMemo(() => {
    const a = data.alerts[0];
    if (!a || Date.now() / 1000 - a.timestamp > ALERT_BANNER_MAX_AGE_S) return null;
    const { title, instructions } = splitAlertText(a.payloadText);
    return { packetId: a.packetId, title, instructions, lat: a.lat ?? 0, lon: a.lon ?? 0, timestamp: a.timestamp, isVerifiedSignature: true, subtype: a.subtype };
  }, [data.alerts]);

  const contacts: TrustedContact[] = useMemo(
    () => data.contacts.map((c) => ({ id: c.id, name: c.name, boxPublicKey: c.boxPublicKeyBase64, addedAt: Math.floor(c.addedAt / 1000) })),
    [data.contacts],
  );

  const messages: P2PChatMessage[] = useMemo(
    () =>
      data.dms
        .filter((m) => m.senderId === me.senderId || m.targetId === me.senderId)
        .sort((a, b) => a.timestamp - b.timestamp || (a.id ?? 0) - (b.id ?? 0))
        .map((m) => {
          const outgoing = m.senderId === me.senderId;
          const status = m.status === 'DELIVERED' ? 'acked' : outgoing && !routeTree[m.packetId] ? 'queued' : 'sent_mesh';
          return {
            id: `${m.id ?? m.packetId}`,
            packetId: m.packetId,
            contactId: outgoing ? m.targetId : m.senderId,
            senderId: m.senderId,
            text: m.plaintext ?? '🔒 Zaszyfrowana wiadomość od nieznanego nadawcy — dodaj kontakt, aby odczytać',
            timestamp: m.timestamp,
            isOutgoing: outgoing,
            status,
          } satisfies P2PChatMessage;
        }),
    [data.dms, me.senderId, routeTree],
  );

  const myLinks = links.filter((l) => l.a === myNodeId || l.b === myNodeId);
  const meshLinkStatus: MeshLinkStatus = !myNode?.online
    ? 'OFFLINE_QUEUE'
    : myLinks.some((l) => l.type === 'LORA_868MHZ')
      ? 'LORA_BRIDGE'
      : myLinks.length
        ? 'BLE_P2P'
        : 'OFFLINE_QUEUE';

  return {
    identity,
    isOnline: backendStatus === 'ONLINE' && (myNode?.online ?? false) && myLinks.length > 0,
    meshLinkStatus,
    airtimeUsedMs: myNode?.airtimeUsedMs ?? 0,
    queuedCount: messages.filter((m) => m.isOutgoing && m.status === 'queued').length,
    resources,
    hazards,
    activeAlert,
    contacts,
    messages,
    onSendHazardReport,
    onSendP2PMessage,
    onAddContact,
    userLocation: gps ?? (myNode ? { lat: myNode.lat, lon: myNode.lon } : undefined),
    onChangeLocation,
    rejectedAlert,
    friendRequests: friends.pending,
    onAcceptFriend,
    onRejectFriend,
  };
}
