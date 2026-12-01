import { useState } from 'react';
import { Boxes } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export default function Login() {
  const { signIn, signUp } = useAuth();
  const [mode, setMode] = useState('in');
  const [f, setF] = useState({ email: '', password: '', name: '' });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const { error, data } = mode === 'in' ? await signIn(f.email, f.password) : await signUp(f.email, f.password, f.name);
    setBusy(false);
    if (error) setMsg({ tone: 'error', text: error.message });
    else if (mode === 'up' && !data.session) setMsg({ tone: 'success', text: 'Check your inbox to confirm your email, then sign in.' });
  };

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <div className="brand dark"><Boxes size={26} /> <span>Asset Manager</span></div>
        <p className="muted">IT asset & stock management for AS, CL and Shared, managed from DSV</p>
        {mode === 'up' && <input placeholder="Full name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}
        <input type="email" required placeholder="Email" autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        <input type="password" required minLength={6} placeholder="Password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
          value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
        {msg && <div className={`callout ${msg.tone}`}>{msg.text}</div>}
        <button className="btn btn-primary block" disabled={busy}>{busy ? 'Please wait…' : mode === 'in' ? 'Sign in' : 'Create account'}</button>
        <button type="button" className="link-btn" onClick={() => setMode(mode === 'in' ? 'up' : 'in')}>
          {mode === 'in' ? 'No account? Create one' : 'Have an account? Sign in'}
        </button>
      </form>
    </div>
  );
}
