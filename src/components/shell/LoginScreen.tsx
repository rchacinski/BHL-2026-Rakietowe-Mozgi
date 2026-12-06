// Ekran logowania: wybór roli (obywatel / Sztab Kryzysowy). Działa w pełni offline.

import { useState } from 'react';
import { LogIn, RadioTower, Waypoints, Smartphone } from 'lucide-react';
import { COMMAND_ACCOUNT, login, type Role } from './session';
import { ThemeToggle } from './ThemeToggle';

export function LoginScreen() {
  const [role, setRole] = useState<Role>('citizen');
  const [name, setName] = useState('');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (role === 'citizen') {
      login({ role: 'citizen', name: name.trim() || 'Obywatel' });
      return;
    }
    if (user.trim().toLowerCase() === COMMAND_ACCOUNT.login && password === COMMAND_ACCOUNT.password) {
      login({ role: 'command', name: 'Sztab Kryzysowy' });
    } else {
      setError('Nieprawidłowy login lub hasło.');
    }
  };

  const input =
    'w-full min-h-12 rounded-xl border border-slate-700 bg-slate-950 px-3.5 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-400';

  return (
    <div className="flex min-h-full items-center justify-center bg-black p-4">
      <div className="absolute right-3 top-3">
        <ThemeToggle />
      </div>
      <form onSubmit={submit} className="w-full max-w-sm space-y-5 rounded-2xl border border-slate-800 bg-slate-950 p-6 shadow-2xl">
        <div className="flex flex-col items-center gap-2 text-center">
          <Waypoints className="text-red-500" size={44} />
          <div className="text-2xl font-black tracking-[0.2em] text-white">OmniNode</div>
          <div className="text-xs text-slate-400">Łączność kryzysowa bez internetu</div>
        </div>

        <div className="grid grid-cols-2 gap-2" role="tablist">
          <RoleButton active={role === 'citizen'} onClick={() => setRole('citizen')} icon={<Smartphone size={20} />}>
            Obywatel
          </RoleButton>
          <RoleButton active={role === 'command'} onClick={() => setRole('command')} icon={<RadioTower size={20} />}>
            Sztab kryzysowy
          </RoleButton>
        </div>

        {role === 'citizen' ? (
          <label className="block space-y-1.5">
            <span className="text-xs font-bold text-slate-400">Twoje imię (widoczne dla znajomych)</span>
            <input className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="np. Anna" maxLength={24} autoFocus />
          </label>
        ) : (
          <div className="space-y-3">
            <label className="block space-y-1.5">
              <span className="text-xs font-bold text-slate-400">Login</span>
              <input
                className={input}
                value={user}
                onChange={(e) => {
                  setUser(e.target.value);
                  setError(null);
                }}
                autoComplete="username"
                autoFocus
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-bold text-slate-400">Hasło</span>
              <input
                className={input}
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
                autoComplete="current-password"
              />
            </label>
            {error && <p className="text-sm font-semibold text-red-400">{error}</p>}
          </div>
        )}

        <button type="submit" className="flex min-h-13 w-full items-center justify-center gap-2 rounded-xl bg-red-600 py-3 text-base font-black text-white hover:bg-red-500">
          <LogIn size={18} /> Zaloguj
        </button>
      </form>
    </div>
  );
}

function RoleButton({ active, onClick, icon, children }: { active: boolean; onClick(): void; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-xl border-2 text-sm font-bold transition-colors ${
        active ? 'border-cyan-400 bg-cyan-950/60 text-cyan-200' : 'border-slate-800 text-slate-400 hover:border-slate-600'
      }`}
    >
      {icon}
      {children}
    </button>
  );
}
