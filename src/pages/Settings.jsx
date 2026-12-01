import { useState } from 'react';
import { Trash2, Plus, KeyRound, Pencil } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import DataTable from '../components/DataTable';
import Modal from '../components/Modal';
import { Field } from '../components/Selects';
import { useAuth } from '../context/AuthContext';
import { useLookups } from '../context/LookupsContext';
import { useToast } from '../context/ToastContext';
import { useAsync } from '../hooks/useAsync';
import { supabase } from '../lib/supabase';
import { rpc, unwrap } from '../lib/data';
import { fmtDate } from '../lib/format';

export default function Settings() {
  const { isAdmin, user } = useAuth();
  const { categories, locations, reload } = useLookups();
  const toast = useToast();
  const [cat, setCat] = useState({ name: '', code: '', requires_serial: false, low_stock_threshold: 0 });
  const [loc, setLoc] = useState('');
  const { data: users, reload: reloadUsers } = useAsync(() => unwrap(supabase.from('profiles').select('*').order('created_at')), []);
  const [userModal, setUserModal] = useState(null); // { mode: 'add' | 'edit' | 'password', user? }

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
        <div className="card-head pad">
          <div><h3>Users</h3><span className="muted small">People who can sign in. Viewers are read-only.</span></div>
          {isAdmin && <button className="btn btn-primary" onClick={() => setUserModal({ mode: 'add' })}><Plus size={16} /> Add user</button>}
        </div>
        <DataTable
          rows={users}
          columns={[
            { key: 'full_name', label: 'Name', render: (u) => <b>{u.full_name || '—'}</b> },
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
            { key: 'created_at', label: 'Added', get: (u) => fmtDate(u.created_at) },
            ...(isAdmin ? [{
              key: '_a', label: '', sortable: false,
              render: (u) => (
                <div className="row-actions">
                  <button className="icon-btn" title="Edit name" aria-label="Edit name" onClick={() => setUserModal({ mode: 'edit', user: u })}><Pencil size={16} /></button>
                  <button className="icon-btn" title="Set password" aria-label="Set password" onClick={() => setUserModal({ mode: 'password', user: u })}><KeyRound size={16} /></button>
                  {u.id !== user.id && (
                    <button className="icon-btn" title="Delete user" aria-label="Delete user"
                      onClick={() => window.confirm(`Delete ${u.email}? They will no longer be able to sign in.`) && act(() => rpc('admin_delete_user', { p_user_id: u.id }), 'User deleted').then(reloadUsers)}>
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              ),
            }] : []),
          ]}
        />
      </div>
      {userModal && <UserModal {...userModal} onClose={() => setUserModal(null)} onDone={reloadUsers} />}
    </div>
  );
}

function UserModal({ mode, user, onClose, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({ email: '', full_name: user?.full_name || '', password: '', role: 'viewer' });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const title = mode === 'add' ? 'Add user' : mode === 'edit' ? `Edit ${user.email}` : `Set password for ${user.email}`;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (mode === 'add') {
        await rpc('admin_create_user', { p_email: f.email, p_password: f.password, p_full_name: f.full_name || null, p_role: f.role });
        toast.success(`${f.email} can now sign in`);
      } else if (mode === 'edit') {
        await unwrap(supabase.from('profiles').update({ full_name: f.full_name.trim() || null }).eq('id', user.id));
        toast.success('User updated');
      } else {
        await rpc('admin_set_password', { p_user_id: user.id, p_password: f.password });
        toast.success(`Password changed for ${user.email}`);
      }
      onDone?.();
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}
      footer={<><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button><button form="user-form" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></>}>
      <form id="user-form" className="grid-form one" onSubmit={submit}>
        {mode === 'add' && <Field label="Email *"><input type="email" required autoFocus value={f.email} onChange={set('email')} /></Field>}
        {mode !== 'password' && <Field label="Full name"><input value={f.full_name} onChange={set('full_name')} autoFocus={mode === 'edit'} /></Field>}
        {mode !== 'edit' && (
          <Field label={mode === 'add' ? 'Password *' : 'New password *'} hint="At least 6 characters. Share it with the user securely.">
            <input type="text" required minLength={6} autoComplete="new-password" value={f.password} onChange={set('password')} autoFocus={mode === 'password'} />
          </Field>
        )}
        {mode === 'add' && (
          <Field label="Role">
            <select value={f.role} onChange={set('role')}>
              <option value="viewer">Viewer (read-only)</option>
              <option value="admin">Admin</option>
            </select>
          </Field>
        )}
      </form>
    </Modal>
  );
}
