import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import naclUtil from 'tweetnacl-util';
import { deriveSenderId } from '../../protocol/crypto';
import { ArrowLeft, Camera, Check, CheckCheck, Clock, Plus, Send, UserPlus, X } from 'lucide-react';
import { MAX_DM_PLAINTEXT } from '../../shared/protocolLimits';
import {
  type CitizenIdentity,
  formatTimeShort,
  type MessageDeliveryStatus,
  type P2PChatMessage,
  type TrustedContact,
} from './types';

interface ContactsChatProps {
  identity: CitizenIdentity;
  contacts: TrustedContact[];
  messages: P2PChatMessage[];
  onSendMessage: (contact: TrustedContact, text: string) => void;
  onAddContact: (contact: TrustedContact) => void;
}

/** Limit wiadomości: maks. tyle wiadomości w oknie czasowym (ochrona przepustowości sieci mesh). */
export const MESSAGE_RATE_LIMIT = 5;
export const MESSAGE_RATE_WINDOW_S = 60;
/** Limit długości: tekst musi zmieścić się w jednej zaszyfrowanej ramce OMNI-BIN-v1. */
export const MESSAGE_MAX_BYTES = MAX_DM_PLAINTEXT;

const utf8Bytes = (t: string) => new TextEncoder().encode(t).length;

const QUICK_MESSAGES = [
  'Jestem bezpieczny/a.',
  'Potrzebuję pomocy na mojej pozycji.',
  'Idę do najbliższego punktu wody.',
];

function DeliveryBadge({ status }: { status: MessageDeliveryStatus }) {
  if (status === 'acked') {
    return <CheckCheck className="w-4 h-4 text-emerald-400" aria-label="Dostarczono" />;
  }
  if (status === 'sent_mesh') {
    return <Check className="w-4 h-4 text-slate-400" aria-label="Wysłano" />;
  }
  return <Clock className="w-3.5 h-3.5 text-amber-400" aria-label="Czeka na zasięg" />;
}

export const ContactsChat: React.FC<ContactsChatProps> = ({
  identity,
  contacts,
  messages,
  onSendMessage,
  onAddContact,
}) => {
  // Start: lista wszystkich rozmów (czat otwiera się dopiero po wybraniu osoby).
  const [selectedContactId, setSelectedContactId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addMode, setAddMode] = useState<'manual' | 'qr'>('qr');
  const [inviteInput, setInviteInput] = useState('');
  const [customName, setCustomName] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // Ostatnio przeczytane (czas ostatniej wiadomości w otwartym czacie) — do licznika nowych.
  const [readAt, setReadAt] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem('aegis-chat-read') ?? '{}') as Record<string, number>;
    } catch {
      return {};
    }
  });
  useEffect(() => {
    if (!selectedContactId) return;
    const last = messages.filter((m) => m.contactId === selectedContactId).reduce((t, m) => Math.max(t, m.timestamp), 0);
    if (last && (readAt[selectedContactId] ?? 0) < last) {
      const next = { ...readAt, [selectedContactId]: last };
      setReadAt(next);
      localStorage.setItem('aegis-chat-read', JSON.stringify(next));
    }
  }, [selectedContactId, messages, readAt]);

  /** Wszystkie rozmowy: najnowsza na górze, znajomi bez wiadomości na końcu. */
  const conversations = useMemo(
    () =>
      contacts
        .map((contact) => {
          const msgs = messages.filter((m) => m.contactId === contact.id);
          const lastMsg = msgs[msgs.length - 1];
          const unread = msgs.filter((m) => !m.isOutgoing && m.timestamp > (readAt[contact.id] ?? 0)).length;
          return { contact, lastMsg, unread };
        })
        .sort((a, b) => (b.lastMsg?.timestamp ?? 0) - (a.lastMsg?.timestamp ?? 0)),
    [contacts, messages, readAt],
  );

  const activeContact = useMemo(
    () => contacts.find((c) => c.id === selectedContactId) ?? null,
    [contacts, selectedContactId]
  );

  const activeMessages = useMemo(() => {
    if (!activeContact) return [];
    return messages
      .filter((m) => m.contactId === activeContact.id)
      .sort((a, b) => a.timestamp - b.timestamp);
  }, [messages, activeContact]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeMessages.length]);

  // Manage QR camera scanner lifecycle
  useEffect(() => {
    if (!addModalOpen || addMode !== 'qr') {
      if (scannerRef.current) {
        stopScanner(scannerRef.current);
        scannerRef.current = null;
      }
      return;
    }

    let cancelled = false;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setScanError(
        'Przeglądarka blokuje kamerę na stronie bez HTTPS. Otwórz aplikację przez https:// albo wklej kod znajomego.'
      );
      return;
    }
    const regionId = 'omninode-qr-reader';
    const scanner = new Html5Qrcode(regionId);
    scannerRef.current = scanner;
    setScanError(null);

    scanner
      .start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 220, height: 220 } },
        (decodedText: string) => {
          if (cancelled) return;
          parseRef.current(decodedText);
        },
        () => {
          // Ignore frame decode misses
        }
      )
      .then(() => {
        // Kamera ruszyła dopiero po zamknięciu okna / zmianie trybu — wyłącz ją od razu.
        if (cancelled) stopScanner(scanner);
      })
      .catch(() => {
        if (!cancelled) {
          setScanError(
            'Brak dostępu do kamery lub brak kamery w urządzeniu. Użyj wklejenia klucza ręcznie.'
          );
        }
      });

    return () => {
      cancelled = true;
      stopScanner(scanner);
      if (scannerRef.current === scanner) scannerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addModalOpen, addMode]);

  const parseAndAddInvite = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setFormError('Wklej kod zaproszenia lub ID AEG-XXXX-XXXX.');
      return;
    }

    let parsedId = '';
    let parsedKey = '';
    let parsedName = customName.trim();

    if (trimmed.startsWith('{')) {
      try {
        const obj = JSON.parse(trimmed) as {
          id?: string;
          senderId?: string;
          name?: string;
          displayName?: string;
          boxPublicKey?: string;
        };
        parsedId = (obj.id || obj.senderId || '').toUpperCase();
        parsedKey = obj.boxPublicKey || '';
        if (!parsedName) {
          parsedName = obj.name || obj.displayName || '';
        }
      } catch {
        setFormError('Nieprawidłowy format JSON zaproszenia.');
        return;
      }
    } else if (trimmed.includes('|')) {
      const [idPart, keyPart, namePart] = trimmed.split('|');
      parsedId = (idPart || '').trim().toUpperCase();
      parsedKey = (keyPart || '').trim();
      if (!parsedName && namePart) {
        parsedName = namePart.trim();
      }
    } else if (/^AEG-[0-9A-F]{4}-[0-9A-F]{4}$/i.test(trimmed)) {
      // A bare ID is not enough for E2EE: the X25519 public key is required (scan the QR code).
      setFormError('Samo ID nie wystarczy do szyfrowania — zeskanuj QR albo wklej pełny kod zaproszenia (z kluczem publicznym).');
      return;
    }

    if (!parsedId.startsWith('AEG-') || parsedId.length < 8) {
      setFormError('ID kontaktu musi mieć format AEG-XXXX-XXXX.');
      return;
    }

    // The ID is a fingerprint of the key: reject invites where they do not match (spoofing).
    let keyBytes: Uint8Array | null = null;
    try {
      keyBytes = naclUtil.decodeBase64(parsedKey);
    } catch {
      keyBytes = null;
    }
    if (!keyBytes || keyBytes.length !== 32) {
      setFormError('Nieprawidłowy klucz publiczny X25519 (oczekiwano 32 bajtów Base64).');
      return;
    }
    if (deriveSenderId(keyBytes) !== parsedId) {
      setFormError('ID nie pasuje do klucza publicznego — możliwa próba podszycia się.');
      return;
    }

    if (parsedId === identity.senderId) {
      setFormError('Nie możesz dodać własnego urządzenia jako kontaktu.');
      return;
    }

    const newContact: TrustedContact = {
      id: parsedId,
      name: parsedName || `Kontakt ${parsedId.slice(0, 8)}`,
      boxPublicKey: parsedKey,
      addedAt: Math.floor(Date.now() / 1000),
    };

    onAddContact(newContact);
    setSelectedContactId(newContact.id);
    setInviteInput('');
    setCustomName('');
    setFormError(null);
    setAddModalOpen(false);
  };

  // Limit wiadomości — liczony z historii wysłanych wiadomości (przetrwa przeładowanie strony).
  const [nowS, setNowS] = useState(() => Math.floor(Date.now() / 1000));
  const recentSent = messages
    .filter((m) => m.isOutgoing && nowS - m.timestamp < MESSAGE_RATE_WINDOW_S)
    .map((m) => m.timestamp)
    .sort((a, b) => a - b);
  const limitReached = recentSent.length >= MESSAGE_RATE_LIMIT;
  const retryIn = limitReached ? Math.max(1, recentSent[0] + MESSAGE_RATE_WINDOW_S - nowS) : 0;
  useEffect(() => {
    if (!limitReached) return;
    const t = window.setInterval(() => setNowS(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(t);
  }, [limitReached]);
  useEffect(() => setNowS(Math.floor(Date.now() / 1000)), [messages.length]);

  const draftBytes = utf8Bytes(draftText.trim());
  const tooLong = draftBytes > MESSAGE_MAX_BYTES;

  // Skaner wywołuje zawsze najnowszą wersję parsera (bez nieaktualnych domknięć).
  const parseRef = useRef(parseAndAddInvite);
  parseRef.current = parseAndAddInvite;

  const handleSend = (textToSend?: string) => {
    if (!activeContact || limitReached) return;
    const text = (textToSend ?? draftText).trim();
    if (!text || utf8Bytes(text) > MESSAGE_MAX_BYTES) return;
    onSendMessage(activeContact, text);
    if (!textToSend) {
      setDraftText('');
    }
  };

  return (
    <div className="flex flex-col h-full w-full bg-slate-950 text-slate-100">
      {/* Header with User ID and Add Contact Button */}
      <div className="flex items-center justify-between gap-2 px-3 py-2.5 bg-slate-900 border-b border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          {activeContact ? (
            <button
              type="button"
              onClick={() => setSelectedContactId(null)}
              className="min-h-[48px] min-w-[48px] rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-200 active:bg-slate-700"
              aria-label="Powrót do listy znajomych"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          ) : null}
          <div className="min-w-0">
            <h2 className="text-base font-black text-white truncate">
              {activeContact ? activeContact.name : 'Wiadomości'}
            </h2>
          </div>
        </div>

        {!activeContact && (
        <button
          type="button"
          onClick={() => {
            setFormError(null);
            setAddModalOpen(true);
          }}
          className="min-h-[48px] px-3.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-xs flex items-center gap-1.5 shrink-0"
        >
          <UserPlus className="w-4 h-4" />
          Dodaj
        </button>
        )}
      </div>

      {/* Contact List View */}
      {!activeContact && (
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
          {contacts.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-800 p-6 text-center text-sm text-slate-400 mt-4">
              Nie masz jeszcze znajomych. Kliknij „Dodaj” i zeskanuj kod QR znajomego.
            </div>
          ) : (
            conversations.map(({ contact, lastMsg, unread }) => {
              return (
                <button
                  key={contact.id}
                  type="button"
                  onClick={() => setSelectedContactId(contact.id)}
                  className="w-full min-h-[68px] p-3.5 rounded-2xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 flex items-center justify-between gap-3 text-left active:scale-[0.99] transition-transform"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 rounded-full bg-cyan-950 border border-cyan-500/50 text-cyan-300 font-black text-sm flex items-center justify-center shrink-0">
                      {contact.name.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-white truncate">
                        {contact.name}
                      </p>
                      <p className={`text-xs truncate mt-0.5 ${unread ? 'text-white font-bold' : 'text-slate-300'}`}>
                        {lastMsg ? `${lastMsg.isOutgoing ? 'Ty: ' : ''}${lastMsg.text}` : 'Brak wiadomości — napisz pierwszy'}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    {lastMsg && (
                      <span className="text-xs text-slate-400 block">
                        {formatTimeShort(lastMsg.timestamp)}
                      </span>
                    )}
                    {unread > 0 && (
                      <span className="mt-1 inline-flex min-w-5 h-5 px-1.5 items-center justify-center rounded-full bg-cyan-500 text-slate-950 text-[11px] font-black">
                        {unread}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      )}

      {/* Active Chat Thread */}
      {activeContact && (
        <>
          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {activeMessages.length === 0 && (
              <div className="text-center text-xs text-slate-500 py-8">
                Brak wiadomości.
              </div>
            )}

            {activeMessages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${
                  msg.isOutgoing ? 'items-end' : 'items-start'
                }`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm ${
                    msg.isOutgoing
                      ? 'bg-cyan-950/90 border border-cyan-500/50 text-white rounded-br-sm'
                      : 'bg-slate-800 border border-slate-700 text-slate-100 rounded-bl-sm'
                  }`}
                >
                  <p className="leading-snug break-words">{msg.text}</p>
                  <div className="flex items-center justify-end gap-1.5 mt-1">
                    <span className="text-[11px] text-slate-400">
                      {formatTimeShort(msg.timestamp)}
                    </span>
                    {msg.isOutgoing && <DeliveryBadge status={msg.status} />}
                  </div>
                </div>
              </div>
            ))}
            <div ref={messagesEndRef} />
          </div>

          {/* Quick Emergency Chips */}
          <div className="px-3 py-1.5 flex items-center gap-1.5 overflow-x-auto bg-slate-900/70 border-t border-slate-800">
            {QUICK_MESSAGES.map((quick) => (
              <button
                key={quick}
                type="button"
                onClick={() => handleSend(quick)}
                disabled={limitReached}
                className="min-h-[36px] px-3 rounded-full bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-xs font-semibold text-cyan-200 whitespace-nowrap"
              >
                {quick}
              </button>
            ))}
          </div>

          {/* Pole wiadomości z limitem długości i liczby wiadomości */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend();
            }}
            className="p-2.5 bg-slate-900 border-t border-slate-800 space-y-1"
          >
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                disabled={limitReached}
                placeholder={limitReached ? `Limit wiadomości — poczekaj ${retryIn} s` : 'Wiadomość…'}
                className={`flex-1 min-h-[48px] px-3.5 rounded-xl bg-slate-950 border text-sm text-white placeholder-slate-500 focus:outline-none disabled:opacity-60 ${
                  tooLong ? 'border-red-500' : 'border-slate-700 focus:border-cyan-400'
                }`}
              />
              <button
                type="submit"
                disabled={!draftText.trim() || tooLong || limitReached}
                aria-label="Wyślij wiadomość"
                className="min-h-[48px] min-w-[52px] rounded-xl bg-cyan-500 disabled:bg-slate-800 disabled:text-slate-600 text-slate-950 font-black flex items-center justify-center"
              >
                <Send className="w-5 h-5" />
              </button>
            </div>
            <div className="flex justify-between px-1 text-[11px] text-slate-500">
              <span className={limitReached ? 'text-amber-400 font-semibold' : ''}>
                {limitReached
                  ? `Wykorzystano limit ${MESSAGE_RATE_LIMIT} wiadomości / min`
                  : `Pozostało ${MESSAGE_RATE_LIMIT - recentSent.length} z ${MESSAGE_RATE_LIMIT} wiadomości / min`}
              </span>
              <span className={tooLong ? 'text-red-400 font-semibold' : ''}>
                {draftBytes}/{MESSAGE_MAX_BYTES}
              </span>
            </div>
          </form>
        </>
      )}

      {/* Add Trusted Contact Modal */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center p-3">
          <div className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-700 p-4 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black text-white flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-cyan-400" />
                Dodaj znajomego
              </h3>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="min-h-[44px] min-w-[44px] rounded-xl bg-slate-800 text-slate-300 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Mode Switcher */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAddMode('manual')}
                className={`min-h-[44px] rounded-xl text-xs font-bold border ${
                  addMode === 'manual'
                    ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                    : 'bg-slate-800 text-slate-300 border-slate-700'
                }`}
              >
                Wklej kod
              </button>
              <button
                type="button"
                onClick={() => setAddMode('qr')}
                className={`min-h-[44px] rounded-xl text-xs font-bold border flex items-center justify-center gap-1.5 ${
                  addMode === 'qr'
                    ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                    : 'bg-slate-800 text-slate-300 border-slate-700'
                }`}
              >
                <Camera className="w-4 h-4" />
                Skanuj QR
              </button>
            </div>

            {addMode === 'qr' ? (
              <div className="space-y-2">
                <div
                  id="omninode-qr-reader"
                  className="w-full rounded-xl overflow-hidden bg-black min-h-[220px]"
                />
                {scanError && (
                  <p className="text-xs text-amber-300 bg-amber-950/60 border border-amber-600/50 rounded-lg p-2.5">
                    {scanError}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="Imię znajomego (opcjonalnie)"
                  className="w-full min-h-[48px] px-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white placeholder-slate-500"
                />
                <textarea
                  rows={3}
                  value={inviteInput}
                  onChange={(e) => setInviteInput(e.target.value)}
                  placeholder="Wklej skopiowany kod zaproszenia…"
                  className="w-full p-3 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white placeholder-slate-500"
                />
                {formError && (
                  <p className="text-xs text-red-300 font-semibold">{formError}</p>
                )}
                <button
                  type="button"
                  onClick={() => parseAndAddInvite(inviteInput)}
                  className="w-full min-h-[48px] rounded-xl bg-cyan-500 text-slate-950 font-black text-sm flex items-center justify-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  Zapisz kontakt
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/** html5-qrcode rzuca wyjątek synchronicznie, gdy skaner nie działa (np. kamera zablokowana) — zatrzymaj bezpiecznie. */
function stopScanner(scanner: Html5Qrcode) {
  let stopping: Promise<unknown> = Promise.resolve();
  try {
    if (scanner.isScanning) stopping = scanner.stop();
  } catch {
    /* skaner nie był uruchomiony */
  }
  stopping
    .catch(() => undefined)
    .finally(() => {
      try {
        scanner.clear();
      } catch {
        /* nic do wyczyszczenia */
      }
    });
}
