import React, { useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Check, Copy, LogOut, MapPin, Moon, Sun } from 'lucide-react';
import { PLACE_LABEL, usePlaces } from './places';
import { MapDownloadCard, PlacesSetup } from './PlacesSetup';
import { toggleTheme, useTheme } from '../shell/session';
import { type CitizenIdentity } from './types';

interface StatusQrTabProps {
  identity: CitizenIdentity;
  onLogout?: () => void;
}

/** Profil obywatela: kod QR do dodania przez znajomych + ustawienia. */
export const StatusQrTab: React.FC<StatusQrTabProps> = ({ identity, onLogout }) => {
  const [copied, setCopied] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [editPlaces, setEditPlaces] = useState(false);
  const places = usePlaces();
  const theme = useTheme();

  const invitePayload = useMemo(
    () =>
      JSON.stringify({
        id: identity.senderId,
        name: identity.displayName,
        boxPublicKey: identity.boxPublicKey,
      }),
    [identity]
  );

  // Krótszy kod do wklejenia: ID|klucz|imię (parser przyjmuje też JSON z kodu QR).
  const inviteCode = `${identity.senderId}|${identity.boxPublicKey}|${identity.displayName}`;

  const handleCopy = async () => {
    const ok = await copyText(inviteCode);
    setCopied(ok);
    if (!ok) setShowCode(true); // schowek zablokowany (np. http na telefonie) — pokaż kod do zaznaczenia
    setTimeout(() => setCopied(false), 2500);
  };

  const row =
    'w-full min-h-[56px] px-4 rounded-2xl border border-slate-800 bg-slate-900 text-sm font-bold flex items-center justify-between';

  if (editPlaces) {
    return (
      <div className="flex-1 min-h-0">
        <PlacesSetup onDone={() => setEditPlaces(false)} onCancel={() => setEditPlaces(false)} />
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-slate-950 p-4 space-y-3">
      <div className="rounded-2xl bg-slate-900 border border-slate-800 p-5 flex flex-col items-center text-center gap-3">
        <p className="text-lg font-black text-white">{identity.displayName}</p>
        {/* QR zawsze na białym tle — skanery nie czytają odwróconych kodów. */}
        <div className="p-3.5 rounded-2xl" style={{ background: '#ffffff' }}>
          <QRCodeSVG value={invitePayload} size={200} level="M" bgColor="#ffffff" fgColor="#000000" />
        </div>
        <p className="text-sm text-slate-400">Pokaż ten kod znajomemu, aby mógł do Ciebie pisać.</p>
        <p className="font-mono text-sm font-bold tracking-wider text-slate-300">{identity.senderId}</p>
        <button
          type="button"
          onClick={handleCopy}
          className="w-full min-h-[48px] px-4 rounded-xl bg-slate-800 border border-slate-700 text-sm font-bold text-cyan-300 flex items-center justify-center gap-2"
        >
          {copied ? (
            <>
              <Check className="w-4 h-4 text-emerald-400" /> Skopiowano
            </>
          ) : (
            <>
              <Copy className="w-4 h-4" /> Skopiuj kod zaproszenia
            </>
          )}
        </button>
        <button type="button" onClick={() => setShowCode((v) => !v)} className="text-xs font-semibold text-slate-400 underline">
          {showCode ? 'Ukryj kod' : 'Pokaż kod tekstowy'}
        </button>
        {showCode && (
          <textarea
            readOnly
            value={inviteCode}
            rows={3}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 p-2.5 font-mono text-xs text-slate-200"
          />
        )}
      </div>

      <button type="button" onClick={() => setEditPlaces(true)} className={`${row} text-slate-200 text-left`}>
        <span className="flex min-w-0 items-center gap-2.5">
          <MapPin className="w-5 h-5 shrink-0" />
          <span className="min-w-0">
            Moje miejsca
            <span className="block truncate text-xs font-semibold text-slate-400">{places.map((p) => PLACE_LABEL[p.kind]).join(' · ') || 'Nie ustawiono'}</span>
          </span>
        </span>
        <span className="text-xs font-black text-cyan-300">ZMIEŃ</span>
      </button>

      <MapDownloadCard />

      <button type="button" onClick={toggleTheme} className={`${row} text-slate-200`}>
        <span className="flex items-center gap-2.5">
          {theme === 'dark' ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />} Motyw
        </span>
        <span className="text-xs font-black text-slate-400">{theme === 'dark' ? 'CIEMNY' : 'JASNY'}</span>
      </button>

      {onLogout && (
        <button type="button" onClick={onLogout} className={`${row} text-red-400`}>
          <span className="flex items-center gap-2.5">
            <LogOut className="w-5 h-5" /> Wyloguj
          </span>
        </button>
      )}
    </div>
  );
};

/** Kopiowanie z rezerwą: Clipboard API działa tylko w bezpiecznym kontekście (https/localhost). */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fallback poniżej */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
