// OmniNode — powłoka aplikacji: logowanie, rozdzielone ekrany obywatela i Sztabu, motyw.

import { useEffect, useState } from 'react';
import { LogOut, Network, RadioTower, Waypoints } from 'lucide-react';
import { CitizenView as CitizenViewUI } from './components/citizen/CitizenView';
import { hasRequiredPlaces, usePlaces } from './components/citizen/places';
import { PlacesSetup } from './components/citizen/PlacesSetup';
import CommandCenterView from './components/command/CommandCenterView';
import { startDemoPeers } from './components/shell/demoPeers';
import { LoginScreen } from './components/shell/LoginScreen';
import { logout, useSession } from './components/shell/session';
import { ThemeToggle } from './components/shell/ThemeToggle';
import { useCitizenBridge } from './components/shell/useCitizenBridge';
import MeshVisualizer from './components/visualizer/MeshVisualizer';
import { meshBus } from './components/visualizer/meshBus';

type CommandView = 'command' | 'mesh';

let connected = false;
function ensureConnected() {
  if (connected) return;
  connected = true;
  meshBus.autoConnect();
  startDemoPeers();
}

export default function App() {
  const session = useSession();
  useEffect(ensureConnected, []);

  if (!session) return <LoginScreen />;
  if (session.role === 'citizen') return <CitizenScreen name={session.name} />;
  return <CommandScreen />;
}

/** Aplikacja obywatela — pełny ekran telefonu, bez narzędzi Sztabu. */
function CitizenScreen({ name }: { name: string }) {
  const places = usePlaces();
  // Miejsca (dom wymagany) są potrzebne, żeby sieć mogła dostarczać wiadomości do tej osoby.
  if (!hasRequiredPlaces(places)) {
    return (
      <div className="mx-auto h-full max-w-md bg-black">
        <PlacesSetup firstRun onDone={() => undefined} />
      </div>
    );
  }
  return <CitizenApp name={name} />;
}

function CitizenApp({ name }: { name: string }) {
  const bridge = useCitizenBridge();
  const withName = { ...bridge, identity: bridge.identity && { ...bridge.identity, displayName: name } };
  return (
    <div className="h-full bg-black">
      <CitizenViewUI bridge={withName} onLogout={logout} />
    </div>
  );
}

/** Stanowisko Sztabu Kryzysowego: pulpit Sztabu + symulator sieci mesh. */
function CommandScreen() {
  const [view, setView] = useState<CommandView>(() => (location.hash === '#mesh' ? 'mesh' : 'command'));
  useEffect(() => {
    history.replaceState(null, '', `#${view}`);
  }, [view]);

  return (
    <div className="flex h-full flex-col bg-black text-slate-200">
      <header className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-950 px-3 py-2">
        <div className="mr-3 flex items-center gap-2">
          <Waypoints className="text-red-500" size={24} />
          <span className="text-base font-black tracking-[0.18em] text-white">OmniNode</span>
        </div>
        <nav className="flex gap-1">
          <Tab active={view === 'command'} onClick={() => setView('command')} icon={<RadioTower size={15} />}>
            Sztab kryzysowy
          </Tab>
          <Tab active={view === 'mesh'} onClick={() => setView('mesh')} icon={<Network size={15} />}>
            Symulator sieci
          </Tab>
        </nav>
        <div className="ml-auto flex items-center gap-1.5">
          <ThemeToggle />
          <button
            type="button"
            onClick={logout}
            className="flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-bold text-slate-300 hover:text-white"
          >
            <LogOut size={15} /> Wyloguj
          </button>
        </div>
      </header>

      <main className="min-h-0 flex-1 p-2">{view === 'command' ? <CommandCenterView /> : <MeshVisualizer />}</main>
    </div>
  );
}

function Tab({ active, onClick, icon, children }: { active: boolean; onClick(): void; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-bold transition ${
        active ? 'bg-white text-black' : 'text-slate-400 hover:bg-slate-900 hover:text-white'
      }`}
    >
      {icon}
      {children}
    </button>
  );
}
