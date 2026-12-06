import React, { useEffect, useState } from 'react';
import { AlertOctagon, Map as MapIcon, MessageSquareLock, QrCode, ShieldCheck, UserPlus } from 'lucide-react';
import { HazardCode } from '../../shared/contracts';
import { ContactsChat } from './ContactsChat';
import { CrisisMap } from './CrisisMap';
import { StatusQrTab } from './StatusQrTab';
import {
  type CitizenBridge,
  type CitizenIdentity,
  type CitizenTab,
  DEFAULT_WARSAW_COORDS,
  DEMO_FRIEND_CONTACT,
  formatDistance,
  type GeoPoint,
  type GlobalAlertItem,
  haversineDistanceMeters,
  type HazardPin,
  INITIAL_WARSAW_RESOURCES,
  type P2PChatMessage,
  type TrustedContact,
} from './types';

interface CitizenViewProps {
  bridge?: CitizenBridge;
  onLogout?: () => void;
}

const FALLBACK_IDENTITY: CitizenIdentity = {
  senderId: 'AEG-7F9A-3C12',
  displayName: 'Obywatel (Warszawa)',
  boxPublicKey: 'local-x25519-pub-YWVnaXMtbWVzaC1jaXRpemVuLWRlbW8',
  signPublicKey: 'local-ed25519-pub-YWVnaXMtbWVzaC1zaWduLWRlbW8',
};

const INITIAL_DEMO_HAZARDS: HazardPin[] = [
  {
    id: 'haz-demo-1',
    packetId: 'a1b2c3d4e5f60001',
    code: HazardCode.FLOOD,
    note: 'Podtopienie jezdni przy Wisłostradzie — przejazd zablokowany.',
    lat: 52.2355,
    lon: 21.0365,
    senderId: 'AEG-4D10-8A22',
    timestamp: Math.floor(Date.now() / 1000) - 420,
    verified: true,
    radiusMeters: 250,
  },
];

export const CitizenView: React.FC<CitizenViewProps> = ({ bridge, onLogout }) => {
  const [activeTab, setActiveTab] = useState<CitizenTab>('chat');
  const userLocation = bridge?.userLocation ?? DEFAULT_WARSAW_COORDS;
  const [focusPoint, setFocusPoint] = useState<GeoPoint | null>(null);
  const [browserOnline, setBrowserOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : false
  );

  // Local fallback states used when bridge props are not provided
  const [localHazards, setLocalHazards] = useState<HazardPin[]>(INITIAL_DEMO_HAZARDS);
  const [localContacts, setLocalContacts] = useState<TrustedContact[]>([
    DEMO_FRIEND_CONTACT,
  ]);
  const [localMessages, setLocalMessages] = useState<P2PChatMessage[]>([
    {
      id: 'msg-init-1',
      packetId: '9988776655443322',
      contactId: DEMO_FRIEND_CONTACT.id,
      senderId: DEMO_FRIEND_CONTACT.id,
      text: 'Jesteśmy przy punkcie wody na Politechnice. Sieć LoRa działa stabilnie.',
      timestamp: Math.floor(Date.now() / 1000) - 300,
      isOutgoing: false,
      status: 'acked',
    },
  ]);
  const [dismissedAlertId, setDismissedAlertId] = useState<string | null>(null);

  const identity = bridge?.identity ?? FALLBACK_IDENTITY;
  const isOnline = bridge?.isOnline ?? browserOnline;
  const resources = bridge?.resources ?? INITIAL_WARSAW_RESOURCES;
  const hazards = bridge?.hazards ?? localHazards;
  const contacts = bridge?.contacts ?? localContacts;
  const messages = bridge?.messages ?? localMessages;
  const activeAlert: GlobalAlertItem | null = bridge?.activeAlert ?? null;

  // Track browser online/offline transitions
  useEffect(() => {
    const handleOnline = () => setBrowserOnline(true);
    const handleOffline = () => setBrowserOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Vibrate on new verified global alert
  useEffect(() => {
    if (activeAlert && activeAlert.isVerifiedSignature) {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate([200, 100, 200]);
      }
      setDismissedAlertId(null);
    }
  }, [activeAlert?.packetId, activeAlert?.isVerifiedSignature]);

  const handleReportHazard = async (report: {
    code: HazardCode;
    note: string;
    lat: number;
    lon: number;
  }) => {
    if (bridge?.onSendHazardReport) {
      await bridge.onSendHazardReport(report);
      return;
    }

    const now = Math.floor(Date.now() / 1000);
    const newHazard: HazardPin = {
      id: `haz-${now}-${Math.random().toString(16).slice(2, 6)}`,
      packetId: Math.random().toString(16).slice(2, 18).padEnd(16, '0'),
      code: report.code,
      note: report.note,
      lat: report.lat,
      lon: report.lon,
      senderId: identity.senderId,
      timestamp: now,
      verified: false,
      radiusMeters: 250,
    };
    setLocalHazards((prev) => [newHazard, ...prev]);
  };

  const handleSendP2PMessage = async (contact: TrustedContact, text: string) => {
    if (bridge?.onSendP2PMessage) {
      await bridge.onSendP2PMessage({
        contact,
        text,
        lat: userLocation.lat,
        lon: userLocation.lon,
      });
      return;
    }

    const now = Math.floor(Date.now() / 1000);
    const msgId = `msg-${now}-${Math.random().toString(16).slice(2, 6)}`;
    const packetId = Math.random().toString(16).slice(2, 18).padEnd(16, '0');

    const newMsg: P2PChatMessage = {
      id: msgId,
      packetId,
      contactId: contact.id,
      senderId: identity.senderId,
      text,
      timestamp: now,
      isOutgoing: true,
      status: isOnline ? 'sent_mesh' : 'queued',
      ttlRemaining: isOnline ? 4 : undefined,
    };

    setLocalMessages((prev) => [...prev, newMsg]);

    if (isOnline) {
      // Simulate mesh ACK progression in standalone mode
      setTimeout(() => {
        setLocalMessages((prev) =>
          prev.map((m) => (m.id === msgId ? { ...m, status: 'acked' } : m))
        );
      }, 1500);
    }
  };

  const handleAddContact = async (contact: TrustedContact) => {
    if (bridge?.onAddContact) {
      await bridge.onAddContact(contact);
      return;
    }
    setLocalContacts((prev) => {
      if (prev.some((c) => c.id === contact.id)) return prev;
      return [contact, ...prev];
    });
  };

  const showAlertBanner =
    activeAlert &&
    activeAlert.isVerifiedSignature &&
    dismissedAlertId !== activeAlert.packetId;

  const tabs: Array<{ id: CitizenTab; label: string; icon: React.ReactNode }> = [
    { id: 'map', label: 'Mapa', icon: <MapIcon className="w-5 h-5" /> },
    { id: 'chat', label: 'Wiadomości', icon: <MessageSquareLock className="w-5 h-5" /> },
    { id: 'status', label: 'Profil', icon: <QrCode className="w-5 h-5" /> },
  ];

  return (
    <div
      className="flex flex-col h-full w-full max-w-md mx-auto bg-black text-slate-100 border-x border-slate-800 overflow-hidden"
    >
      {/* Komunikat Sztabu (zweryfikowany podpis) */}
      {showAlertBanner && activeAlert && (
        <div role="alert" className="bg-red-700 px-3.5 py-3 text-white shrink-0">
          <div className="flex items-start gap-2.5">
            <AlertOctagon className="w-6 h-6 text-amber-300 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold uppercase tracking-wider text-amber-200 flex items-center gap-1">
                Komunikat Sztabu Kryzysowego
                <ShieldCheck className="w-3.5 h-3.5" aria-label="Komunikat zweryfikowany" />
              </p>
              <p className="text-base font-black mt-0.5 leading-tight">{activeAlert.title}</p>
              {activeAlert.instructions && (
                <p className="text-sm text-red-100 mt-0.5 leading-snug">{activeAlert.instructions}</p>
              )}
              <div className="flex items-center gap-2 mt-2">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('map');
                    setFocusPoint({ lat: activeAlert.lat, lon: activeAlert.lon });
                  }}
                  className="min-h-[40px] px-3 rounded-lg bg-amber-300 text-slate-950 font-black text-xs"
                >
                  Pokaż na mapie ({formatDistance(haversineDistanceMeters(userLocation, activeAlert))})
                </button>
                <button
                  type="button"
                  onClick={() => setDismissedAlertId(activeAlert.packetId)}
                  className="min-h-[40px] px-3 rounded-lg bg-black/30 text-xs font-bold text-red-100"
                >
                  Ukryj
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {activeTab === 'map' && (
          <CrisisMap
            userLocation={userLocation}
            resources={resources}
            hazards={hazards}
            activeAlert={activeAlert}
            onReportHazard={handleReportHazard}
            focusPoint={focusPoint}
          />
        )}

        {activeTab === 'chat' && (
          <ContactsChat
            identity={identity}
            contacts={contacts}
            messages={messages}
            onSendMessage={handleSendP2PMessage}
            onAddContact={handleAddContact}
          />
        )}

        {activeTab === 'status' && (
          <StatusQrTab
            identity={identity}
            onLogout={onLogout}
          />
        )}
      </div>

      <nav aria-label="Nawigacja" className="grid grid-cols-3 bg-slate-950 border-t border-slate-800 shrink-0">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`min-h-[58px] flex flex-col items-center justify-center gap-1 text-xs font-bold ${
              activeTab === t.id ? 'text-cyan-300' : 'text-slate-500 hover:text-slate-200'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </nav>

      {bridge?.friendRequests?.[0] && (
        <FriendRequestDialog
          request={bridge.friendRequests[0]}
          more={bridge.friendRequests.length - 1}
          onAccept={() => {
            void bridge.onAcceptFriend?.(bridge.friendRequests![0].senderId);
          }}
          onReject={() => bridge.onRejectFriend?.(bridge.friendRequests![0].senderId)}
        />
      )}
    </div>
  );
};

/** Ktoś zeskanował mój kod QR i zaprasza do znajomych. */
function FriendRequestDialog({
  request,
  more,
  onAccept,
  onReject,
}: {
  request: { senderId: string; name: string };
  more: number;
  onAccept(): void;
  onReject(): void;
}) {
  return (
    <div className="fixed inset-0 z-[1000] flex items-end justify-center bg-black/70 p-4 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="friend-req-title">
      <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-cyan-500/50 bg-cyan-950 text-cyan-300">
            <UserPlus className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <p id="friend-req-title" className="text-base font-black text-white">
              Zaproszenie do znajomych
            </p>
            <p className="truncate text-xs text-slate-400">{request.senderId}</p>
          </div>
        </div>
        <p className="mt-4 text-sm leading-snug text-slate-200">
          <span className="font-black text-white">{request.name}</span> zeskanował(a) Twój kod i chce dodać Cię do znajomych. Po potwierdzeniu będziecie mogli wymieniać szyfrowane wiadomości.
        </p>
        {more > 0 && <p className="mt-2 text-xs text-slate-400">Czeka jeszcze {more} {more === 1 ? 'zaproszenie' : 'zaproszeń'}.</p>}
        <div className="mt-5 grid grid-cols-2 gap-2.5">
          <button type="button" onClick={onReject} className="min-h-[48px] rounded-xl border border-slate-600 font-bold text-slate-200 active:bg-slate-800">
            Odrzuć
          </button>
          <button type="button" onClick={onAccept} className="min-h-[48px] rounded-xl bg-cyan-500 font-black text-slate-950 active:bg-cyan-400">
            Potwierdź
          </button>
        </div>
      </div>
    </div>
  );
}
