import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, X, Search } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import { CompanySelect, Field } from '../components/Selects';
import { EmployeeEmailList } from '../components/AssetModals';
import { useCompany } from '../context/CompanyContext';
import { useLookups } from '../context/LookupsContext';
import { useToast } from '../context/ToastContext';
import { useAsync } from '../hooks/useAsync';
import { useRealtime } from '../hooks/useRealtime';
import { supabase } from '../lib/supabase';
import { fetchAll, rpc } from '../lib/data';
import { errMsg } from '../lib/format';

/**
 * Assign one or several available assets (e.g. a laptop kit) to an employee by email.
 * Each assignment moves the asset out of available stock immediately.
 */
export default function AssignAsset() {
  const [globalCompany] = useCompany();
  const [company, setCompany] = useState(globalCompany || 'AS');
  const { categories } = useLookups();
  const toast = useToast();
  const [emp, setEmp] = useState({ email: '', name: '', department: '', notes: '' });
  const [cart, setCart] = useState([]);
  const [picker, setPicker] = useState(null); // category id
  const [term, setTerm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);

  const { data: available = [], reload } = useAsync(
    () => fetchAll(() => supabase.from('v_assets').select('*').eq('company_code', company).eq('status', 'available').order('asset_tag')),
    [company],
  );
  useRealtime(['assets'], () => reload(true));
  useEffect(() => setCart([]), [company]);

  useEffect(() => {
    const email = emp.email.trim().toLowerCase();
    if (!email.includes('@')) return;
    const t = setTimeout(async () => {
      const { data } = await supabase.from('employees').select('full_name, department').eq('email', email).maybeSingle();
      if (data) setEmp((s) => ({ ...s, name: s.name || data.full_name || '', department: s.department || data.department || '' }));
    }, 300);
    return () => clearTimeout(t);
  }, [emp.email]);

  const inCart = new Set(cart.map((a) => a.id));
  const counts = useMemo(() => {
    const m = {};
    (available || []).forEach((a) => (m[a.category_id] = (m[a.category_id] || 0) + (inCart.has(a.id) ? 0 : 1)));
    return m;
  }, [available, cart]); // eslint-disable-line react-hooks/exhaustive-deps

  const addFirst = (catId) => {
    const a = (available || []).find((x) => x.category_id === catId && !inCart.has(x.id));
    if (a) setCart([...cart, a]);
  };

  const pickList = (available || []).filter((a) => a.category_id === picker && !inCart.has(a.id)).filter((a) => {
    const t = term.trim().toLowerCase();
    return !t || [a.asset_tag, a.serial_number, a.brand, a.model].some((v) => v?.toLowerCase().includes(t));
  });

  const submit = async (e) => {
    e.preventDefault();
    if (!cart.length) return toast.error('Add at least one asset');
    setBusy(true);
    const results = [];
    for (const a of cart) {
      try {
        await rpc('assign_asset', {
          p_asset_id: a.id, p_email: emp.email, p_full_name: emp.name || null, p_notes: emp.notes || null, p_department: emp.department || null,
        });
        results.push({ a, ok: true });
      } catch (err) {
        results.push({ a, ok: false, error: errMsg(err) });
      }
    }
    setBusy(false);
    const ok = results.filter((r) => r.ok).length;
    if (ok) toast.success(`${ok} asset${ok > 1 ? 's' : ''} assigned to ${emp.email}`);
    if (ok < results.length) toast.error(`${results.length - ok} assignment(s) failed`);
    setDone({ email: emp.email.trim().toLowerCase(), results });
    setCart(results.filter((r) => !r.ok).map((r) => r.a));
    reload(true);
  };

  return (
    <div className="page">
      <PageHeader title="Assign assets" subtitle="Pick one or more available items and assign them to an employee by email" />

      {done && (
        <div className="callout success">
          Assigned to <b>{done.email}</b>: {done.results.filter((r) => r.ok).map((r) => r.a.asset_tag).join(', ') || 'none'}
          {done.results.some((r) => !r.ok) && (
            <ul>{done.results.filter((r) => !r.ok).map((r) => <li key={r.a.id}>{r.a.asset_tag}: {r.error}</li>)}</ul>
          )}
          <button className="btn btn-xs" onClick={() => { setDone(null); setEmp({ email: '', name: '', department: '', notes: '' }); }}>Assign to someone else</button>
        </div>
      )}

      <div className="grid-assign">
        <form className="card" onSubmit={submit}>
          <h3>1 · Employee</h3>
          <div className="grid-form one">
            <Field label="Email address *">
              <input type="email" list="employee-emails" required value={emp.email} onChange={(e) => setEmp({ ...emp, email: e.target.value })} placeholder="name@company.com" />
              <EmployeeEmailList />
            </Field>
            <Field label="Full name"><input value={emp.name} onChange={(e) => setEmp({ ...emp, name: e.target.value })} /></Field>
            <Field label="Department"><input value={emp.department} onChange={(e) => setEmp({ ...emp, department: e.target.value })} /></Field>
            <Field label="Notes"><textarea rows={2} value={emp.notes} onChange={(e) => setEmp({ ...emp, notes: e.target.value })} /></Field>
          </div>

          <h3 className="mt">3 · Selected items ({cart.length})</h3>
          {!cart.length ? <p className="muted small">Nothing selected yet.</p> : (
            <ul className="cart">
              {cart.map((a) => (
                <li key={a.id}>
                  <div><b>{a.asset_tag}</b> <span className="muted">{a.category_name}</span>
                    <div className="muted small">{[a.brand, a.model].filter(Boolean).join(' ')} {a.serial_number && `· S/N ${a.serial_number}`}</div>
                  </div>
                  <button type="button" className="icon-btn" onClick={() => setCart(cart.filter((x) => x.id !== a.id))} aria-label="Remove"><X size={16} /></button>
                </li>
              ))}
            </ul>
          )}
          <button className="btn btn-primary block" disabled={busy || !cart.length}>
            {busy ? 'Assigning…' : `Assign ${cart.length || ''} item${cart.length === 1 ? '' : 's'}`}
          </button>
        </form>

        <div className="card">
          <div className="card-head">
            <h3>2 · Choose from {company} stock</h3>
            <CompanySelect value={company} onChange={setCompany} required />
          </div>
          <div className="stock-grid">
            {categories.map((c) => (
              <div key={c.id} className={`stock-tile ${picker === c.id ? 'on' : ''} ${counts[c.id] ? '' : 'empty'}`}>
                <div className="stock-name">{c.name}</div>
                <div className="stock-count">{counts[c.id] || 0}<span> available</span></div>
                <div className="stock-actions">
                  <button type="button" className="btn btn-xs" disabled={!counts[c.id]} onClick={() => addFirst(c.id)}><Plus size={12} /> Next</button>
                  <button type="button" className="btn btn-xs btn-ghost" disabled={!counts[c.id]} onClick={() => { setPicker(picker === c.id ? null : c.id); setTerm(''); }}>Choose</button>
                </div>
              </div>
            ))}
          </div>
          {picker && (
            <div className="picker">
              <div className="search"><Search size={16} /><input autoFocus placeholder="Filter by ID, serial, model…" value={term} onChange={(e) => setTerm(e.target.value)} /></div>
              <ul>
                {pickList.slice(0, 100).map((a) => (
                  <li key={a.id} onClick={() => setCart([...cart, a])}>
                    <b>{a.asset_tag}</b>
                    <span className="muted small">{[a.brand, a.model].filter(Boolean).join(' ')} {a.serial_number && `· ${a.serial_number}`} {a.location_name && `· ${a.location_name}`}</span>
                    <Plus size={14} />
                  </li>
                ))}
                {!pickList.length && <li className="muted">No matching available assets.</li>}
              </ul>
            </div>
          )}
          {!categories.length && <p className="muted">No categories yet — add them in <Link to="/settings">Settings</Link>.</p>}
        </div>
      </div>
    </div>
  );
}
