import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import DataTable from '../components/DataTable';
import { useAuth } from '../context/AuthContext';
import { useLookups } from '../context/LookupsContext';
import { useToast } from '../context/ToastContext';
import { useAsync } from '../hooks/useAsync';
import { supabase } from '../lib/supabase';
import { unwrap } from '../lib/data';

export default function Settings() {
  const { isAdmin, user } = useAuth();
  const { categories, locations, reload } = useLookups();
  const toast = useToast();
  const [cat, setCat] = useState({ name: '', code: '', requires_serial: false, low_stock_threshold: 0 });
  const [loc, setLoc] = useState('');
  const { data: users, reload: reloadUsers } = useAsync(() => unwrap(supabase.from('profiles').select('*').order('created_at')), []);

  const act = async (fn, msg) => {
    try {
      await fn();
      toast.success(msg);
      reload();
      return true;
    } catch (e) {
      toast.error(e.code === '23503' ? 'It is in use and cannot be deleted' : e.code === '23505' ? 'That name or code already exists' : e);
      return false;
    }
  };

  const updateCat = (c, patch) => act(() => unwrap(supabase.from('categories').update(patch).eq('id', c.id)), `${c.name} updated`);

  return (
    <div className="page">
      <PageHeader title="Settings" subtitle={isAdmin ? 'Categories, locations and user roles' : 'Read-only — ask an administrator to make changes'} />

      <div className="card flush">
        <div className="card-head pad"><h3>Asset categories</h3></div>
        <DataTable
          rows={categories}
          columns={[
            { key: 'name', label: 'Category', render: (c) => <b>{c.name}</b> },
            { key: 'code', label: 'ID prefix' },
            {
              key: 'requires_serial', label: 'Serial number',
              render: (c) => (
                <label className="check">
                  <input type="checkbox" disabled={!isAdmin} checked={c.requires_serial} onChange={(e) => updateCat(c, { requires_serial: e.target.checked })} />
                  {c.requires_serial ? 'Required' : 'Optional'}
                </label>
              ),
            },
            {
              key: 'low_stock_threshold', label: 'Min. stock (alert)',
              render: (c) => (
                <input className="num-input" type="number" min="0" disabled={!isAdmin} defaultValue={c.low_stock_threshold}
                  onBlur={(e) => Number(e.target.value) !== c.low_stock_threshold && updateCat(c, { low_stock_threshold: Number(e.target.value) || 0 })} />
              ),
            },
            ...(isAdmin ? [{
              key: '_d', label: '', sortable: false,
              render: (c) => <button className="icon-btn" title="Delete" onClick={() => window.confirm(`Delete ${c.name}?`) && act(() => unwrap(supabase.from('categories').delete().eq('id', c.id)), 'Category deleted')}><Trash2 size={16} /></button>,
            }] : []),
          ]}
        />
        {isAdmin && (
          <form className="inline-form pad" onSubmit={(e) => {
            e.preventDefault();
            act(() => unwrap(supabase.from('categories').insert({ ...cat, code: cat.code.toUpperCase(), low_stock_threshold: Number(cat.low_stock_threshold) || 0 })), 'Category added')
              .then((ok) => ok && setCat({ name: '', code: '', requires_serial: false, low_stock_threshold: 0 }));
          }}>
            <input required placeholder="New category, e.g. Webcam" value={cat.name} onChange={(e) => setCat({ ...cat, name: e.target.value })} />
            <input required placeholder="Prefix (e.g. CAM)" pattern="[A-Za-z0-9]{2,6}" maxLength={6} value={cat.code} onChange={(e) => setCat({ ...cat, code: e.target.value })} />
            <label className="check"><input type="checkbox" checked={cat.requires_serial} onChange={(e) => setCat({ ...cat, requires_serial: e.target.checked })} /> Serial required</label>
            <input type="number" min="0" className="num-input" title="Minimum stock" value={cat.low_stock_threshold} onChange={(e) => setCat({ ...cat, low_stock_threshold: e.target.value })} />
            <button className="btn btn-primary">Add</button>
          </form>
        )}
      </div>

      <div className="card flush">
        <div className="card-head pad"><h3>Locations</h3></div>
        <DataTable
          rows={locations}
          columns={[
            { key: 'name', label: 'Location' },
            ...(isAdmin ? [{
              key: '_d', label: '', sortable: false,
              render: (l) => <button className="icon-btn" title="Delete" onClick={() => window.confirm(`Delete ${l.name}?`) && act(() => unwrap(supabase.from('locations').delete().eq('id', l.id)), 'Location deleted')}><Trash2 size={16} /></button>,
            }] : []),
          ]}
        />
        {isAdmin && (
          <form className="inline-form pad" onSubmit={(e) => { e.preventDefault(); act(() => unwrap(supabase.from('locations').insert({ name: loc.trim() })), 'Location added').then((ok) => ok && setLoc('')); }}>
            <input required placeholder="New location, e.g. Riyadh Office — Floor 3" value={loc} onChange={(e) => setLoc(e.target.value)} />
            <button className="btn btn-primary">Add</button>
          </form>
        )}
      </div>

      <div className="card flush">
        <div className="card-head pad"><h3>Users</h3><span className="muted small">New sign-ups are viewers until promoted</span></div>
        <DataTable
          rows={users}
          columns={[
            { key: 'full_name', label: 'Name' },
            { key: 'email', label: 'Email' },
            {
              key: 'role', label: 'Role',
              render: (u) => (
                <select disabled={!isAdmin || u.id === user.id} value={u.role}
                  onChange={(e) => act(() => unwrap(supabase.from('profiles').update({ role: e.target.value }).eq('id', u.id)), 'Role updated').then(reloadUsers)}>
                  <option value="admin">Admin</option>
                  <option value="viewer">Viewer</option>
                </select>
              ),
            },
          ]}
        />
      </div>
    </div>
  );
}
