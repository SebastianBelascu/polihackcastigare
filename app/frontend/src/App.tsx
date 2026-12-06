import { useEffect, useState } from 'react';
import { useApp } from './state/store';
import { boot, refresh, signIn, signUp } from './state/actions';
import { auth, usingMock } from './api';
import { ActivityDrawer, Toast, TopBar } from './ui/parts/Chrome';
import { HistoryPanel } from './ui/parts/History';
import { RoomStep } from './ui/steps/RoomStep';
import { DesignStep } from './ui/steps/DesignStep';
import { OfferStep } from './ui/steps/OfferStep';
import { OrderStep } from './ui/steps/OrderStep';
import { Workshop } from './ui/workshop/Workshop';
import { DocViewer } from './ui/parts/DocViewer';

export default function App() {
  const ready = useApp((s) => s.ready);
  const bootError = useApp((s) => s.bootError);
  const role = useApp((s) => s.role);
  const step = useApp((s) => s.step);
  const needsLogin = useApp((s) => s.needsLogin);

  useEffect(() => {
    void boot();
    const onLogout = () => useApp.setState({ needsLogin: true, ready: false });
    window.addEventListener('cota:logout', onLogout);
    if (!usingMock) return () => window.removeEventListener('cota:logout', onLogout);
    if (!usingMock) return;
    // mock-ul anunță schimbările din fundal (reconstrucție, aprobări din atelier)
    let off: (() => void) | undefined;
    void import('./mock/server').then(({ onMockChange }) => {
      off = onMockChange((pid) => {
        if (pid === useApp.getState().projectId) void refresh();
      });
    });
    return () => {
      off?.();
      window.removeEventListener('cota:logout', onLogout);
    };
  }, []);

  if (needsLogin) return <Login />;

  if (bootError)
    return (
      <div className="boot">
        <h1>Nu pot porni aplicația</h1>
        <p className="muted">{bootError}</p>
        <button type="button" className="btn btn-primary" onClick={() => location.reload()}>
          Încearcă din nou
        </button>
      </div>
    );
  if (!ready)
    return (
      <div className="boot" aria-busy="true">
        <span className="spinner" aria-hidden />
        <p className="muted">Pregătesc atelierul…</p>
      </div>
    );

  return (
    <div className={`app app--${role === 'staff' ? 'staff' : step}`}>
      <TopBar />
      {role === 'staff' ? <Workshop /> : step === 'camera' ? <RoomStep /> : step === 'mobilier' ? <DesignStep /> : step === 'oferta' ? <OfferStep /> : <OrderStep />}
      <ActivityDrawer />
      {role === 'client' && <HistoryPanel />}
      <Toast />
      {role === 'staff' && <DocViewer />}
    </div>
  );
}

function Login() {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [error, setError] = useState<string | null>(() => auth.takeLinkError());
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const register = mode === 'register';

  if (!auth.configured)
    return (
      <div className="boot">
        <h1>Lipsește configurarea de login</h1>
        <p className="muted">
          Backendul real cere cont. Pune în <code>frontend/.env.local</code> fie <code>VITE_SUPABASE_URL</code> și <code>VITE_SUPABASE_ANON_KEY</code>, fie un <code>VITE_API_TOKEN</code> de test, apoi repornește
          serverul de dezvoltare.
        </p>
      </div>
    );

  const switchMode = (m: 'login' | 'register') => {
    setMode(m);
    setError(null);
    setPassword2('');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (register && password.length < 6) return setError('Parola e prea scurtă: minimum 6 caractere.');
    if (register && password !== password2) return setError('Parolele nu se potrivesc.');
    setSending(true);
    setError(null);
    try {
      if (!register) await signIn(email, password);
      else if ((await signUp(email, password)) === 'confirm_email') setSentTo(email.trim());
    } catch (err) {
      setError((err as Error).message || (register ? 'Înregistrarea a eșuat.' : 'Autentificarea a eșuat.'));
    } finally {
      setSending(false);
    }
  };

  if (sentTo)
    return (
      <div className="boot">
        <div className="login card">
          <h1>Verifică emailul</h1>
          <p className="muted">
            Am trimis un link de confirmare la <strong>{sentTo}</strong>. Deschide-l și te întorci aici logat.
          </p>
          <p className="muted small">Nu vine? Uită-te și în Spam. Dacă ai confirmat deja, intră cu emailul și parola.</p>
          <button
            type="button"
            className="btn btn-lg"
            onClick={() => {
              setSentTo(null);
              switchMode('login');
            }}
          >
            Am confirmat, intru
          </button>
        </div>
      </div>
    );

  return (
    <div className="boot">
      <form className="login card" onSubmit={(e) => void submit(e)}>
        <div className="seg login__tabs" role="tablist" aria-label="Cont">
          <button type="button" role="tab" aria-selected={!register} className={!register ? 'is-on' : ''} onClick={() => switchMode('login')}>
            Intră
          </button>
          <button type="button" role="tab" aria-selected={register} className={register ? 'is-on' : ''} onClick={() => switchMode('register')}>
            Cont nou
          </button>
        </div>
        <h1>{register ? 'Creează cont' : 'Intră în cont'}</h1>
        <p className="muted small">
          {register ? 'Cu un cont îți salvezi proiectele și primești oferta. Durează un minut.' : 'Clienții își văd proiectele; contul de atelier vede și comenzile.'}
        </p>
        <label className="field">
          <span>Email</span>
          <input type="email" autoComplete={register ? 'email' : 'username'} required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="field">
          <span>Parolă</span>
          <input
            type="password"
            autoComplete={register ? 'new-password' : 'current-password'}
            required
            minLength={register ? 6 : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {register && (
          <label className="field">
            <span>Repetă parola</span>
            <input type="password" autoComplete="new-password" required value={password2} onChange={(e) => setPassword2(e.target.value)} />
          </label>
        )}
        {error && (
          <p className="small warn" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn-primary btn-lg" disabled={sending}>
          {sending ? (register ? 'Creez contul…' : 'Intru…') : register ? 'Creează cont' : 'Intră'}
        </button>
      </form>
    </div>
  );
}
