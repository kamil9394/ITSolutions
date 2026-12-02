import { useEffect, useState } from 'react';
import Modal from './Modal';
import { CompanySelect, CategorySelect, LocationSelect, Field } from './Selects';
import { useLookups } from '../context/LookupsContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { rpc, unwrap } from '../lib/data';
import { STATUSES } from '../lib/constants';

function useBusy() {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const run = async (fn, okMsg) => {
    setBusy(true);
    try {
      const res = await fn();
      if (okMsg) toast.success(okMsg);
      return res;
    } catch (e) {
      toast.error(e);
      throw e;
    } finally {
      setBusy(false);
    }
  };
  return [busy, run];
}

const Footer = ({ onClose, busy, label, form, danger }) => (
  <>
    <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
    <button type="submit" form={form} className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>
      {busy ? 'Saving…' : label}
    </button>
  </>
);

/** Datalist of known employees for email autocomplete */
export function EmployeeEmailList({ id = 'employee-emails' }) {
  const [emps, setEmps] = useState([]);
  useEffect(() => {
    supabase.from('employees').select('email, full_name').order('email').limit(2000).then(({ data }) => setEmps(data || []));
  }, []);
  return (
    <datalist id={id}>
      {emps.map((e) => <option key={e.email} value={e.email}>{e.full_name}</option>)}
    </datalist>
  );
}

export function AssetFormModal({ asset, onClose, onDone, defaultCompany }) {
  const { categories } = useLookups();
  const editing = Boolean(asset?.id);
  const [f, setF] = useState(() => ({
    asset_tag: asset?.asset_tag ?? '',
    company_code: asset?.company_code ?? (defaultCompany || 'AS'),
    category_id: asset?.category_id ?? '',
    brand: asset?.brand ?? '',
    model: asset?.model ?? '',
    serial_number: asset?.serial_number ?? '',
    location_id: asset?.location_id ?? '',
    purchase_date: asset?.purchase_date ?? '',
    purchase_cost: asset?.purchase_cost ?? '',
    supplier: asset?.supplier ?? '',
    warranty_end: asset?.warranty_end ?? '',
    notes: asset?.notes ?? '',
    quantity: 1,
    status: 'available',
    emp_email: '',
    emp_name: '',
  }));
  const [busy, run] = useBusy();
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v?.target ? v.target.value : v }));
  const cat = categories.find((c) => c.id === f.category_id);
  const serialRequired = Boolean(cat?.requires_serial);

  const submit = async (e) => {
    e.preventDefault();
    const payload = {
      asset_tag: f.asset_tag.trim() || null,
      category_id: f.category_id,
      brand: f.brand.trim() || null,
      model: f.model.trim() || null,
      serial_number: f.serial_number.trim() || null,
      purchase_date: f.purchase_date || null,
      purchase_cost: f.purchase_cost === '' ? null : Number(f.purchase_cost),
      supplier: f.supplier.trim() || null,
      warranty_end: f.warranty_end || null,
      notes: f.notes.trim() || null,
    };
    if (editing) {
      await run(() => unwrap(supabase.from('assets').update(payload).eq('id', asset.id)), 'Asset updated');
    } else {
      const qty = serialRequired || payload.asset_tag || payload.serial_number ? 1 : Math.max(1, Math.min(500, Number(f.quantity) || 1));
      if (f.status === 'assigned' && !EMAIL_RE.test(f.emp_email.trim())) return;
      const rows = Array.from({ length: qty }, () => ({ ...payload, company_code: f.company_code, location_id: f.location_id || null }));
      const label = f.status === 'available' ? '' : ` as ${STATUSES[f.status].label.toLowerCase()}`;
      await run(async () => {
        const created = await unwrap(supabase.from('assets').insert(rows).select('id'));
        if (f.status !== 'available') {
          for (const c of created) {
            await rpc('change_asset_status', { p_asset_id: c.id, p_status: f.status, p_email: f.emp_email || null, p_full_name: f.emp_name || null, p_notes: 'Set when added' });
          }
        }
      }, qty > 1 ? `${qty} assets added${label}` : `Asset added${label}`);
    }
    onDone?.();
    onClose();
  };

  return (
    <Modal title={editing ? `Edit ${asset.asset_tag}` : 'Add asset'} onClose={onClose} wide
      footer={<Footer onClose={onClose} busy={busy} label={editing ? 'Save changes' : 'Add asset'} form="asset-form" />}>
      <form id="asset-form" className="grid-form" onSubmit={submit}>
        <Field label="Company">
          <CompanySelect value={f.company_code} onChange={set('company_code')} required disabled={editing} />
        </Field>
        <Field label="Category">
          <CategorySelect value={f.category_id} onChange={set('category_id')} required />
        </Field>
        <Field label="Asset ID" hint={editing ? '' : 'Leave blank to auto-generate, e.g. AS-LAP-00001'}>
          <input value={f.asset_tag} onChange={set('asset_tag')} placeholder="Auto" />
        </Field>
        <Field label={`Serial number${serialRequired ? ' *' : ' (optional)'}`}>
          <input value={f.serial_number} onChange={set('serial_number')} required={serialRequired} />
        </Field>
        <Field label="Brand"><input value={f.brand} onChange={set('brand')} /></Field>
        <Field label="Model"><input value={f.model} onChange={set('model')} /></Field>
        {!editing && (
          <Field label="Location"><LocationSelect value={f.location_id} onChange={set('location_id')} allLabel="— None —" /></Field>
        )}
        {!editing && (
          <Field label="Status">
            <StatusPicker value={f.status} onChange={set('status')} email={f.emp_email} onEmail={set('emp_email')} name={f.emp_name} onName={set('emp_name')} />
          </Field>
        )}
        {!editing && !serialRequired && (
          <Field label="Quantity" hint="Accessories without serials can be added in bulk">
            <input type="number" min="1" max="500" value={f.quantity} onChange={set('quantity')}
              disabled={Boolean(f.asset_tag || f.serial_number)} />
          </Field>
        )}
        <Field label="Purchase date"><input type="date" value={f.purchase_date} onChange={set('purchase_date')} /></Field>
        <Field label="Purchase cost"><input type="number" step="0.01" min="0" value={f.purchase_cost} onChange={set('purchase_cost')} /></Field>
        <Field label="Supplier"><input value={f.supplier} onChange={set('supplier')} /></Field>
        <Field label="Warranty end"><input type="date" value={f.warranty_end} onChange={set('warranty_end')} /></Field>
        <Field label="Notes" span={2}><textarea rows={2} value={f.notes} onChange={set('notes')} /></Field>
      </form>
    </Modal>
  );
}

export function AssignModal({ asset, onClose, onDone }) {
  const [f, setF] = useState({ email: '', name: '', department: '', notes: '' });
  const [busy, run] = useBusy();
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  // Prefill name when an existing employee email is entered
  useEffect(() => {
    const email = f.email.trim().toLowerCase();
    if (!email.includes('@')) return;
    const t = setTimeout(async () => {
      const { data } = await supabase.from('employees').select('full_name, department').eq('email', email).maybeSingle();
      if (data) setF((s) => ({ ...s, name: s.name || data.full_name || '', department: s.department || data.department || '' }));
    }, 300);
    return () => clearTimeout(t);
  }, [f.email]);

  const submit = async (e) => {
    e.preventDefault();
    await run(() => rpc('assign_asset', {
      p_asset_id: asset.id, p_email: f.email, p_full_name: f.name || null, p_notes: f.notes || null, p_department: f.department || null,
    }), `${asset.asset_tag} assigned to ${f.email}`);
    onDone?.();
    onClose();
  };

  return (
    <Modal title={`Assign ${asset.asset_tag}`} onClose={onClose}
      footer={<Footer onClose={onClose} busy={busy} label="Assign asset" form="assign-form" />}>
      <form id="assign-form" className="grid-form one" onSubmit={submit}>
        <p className="muted small">{asset.category_name} · {[asset.brand, asset.model].filter(Boolean).join(' ')} {asset.serial_number && `· S/N ${asset.serial_number}`}</p>
        <Field label="Employee email *">
          <input type="email" list="employee-emails" value={f.email} onChange={set('email')} required autoFocus placeholder="name@company.com" />
          <EmployeeEmailList />
        </Field>
        <Field label="Employee name"><input value={f.name} onChange={set('name')} /></Field>
        <Field label="Department"><input value={f.department} onChange={set('department')} /></Field>
        <Field label="Notes"><textarea rows={2} value={f.notes} onChange={set('notes')} /></Field>
      </form>
    </Modal>
  );
}

export function ReturnModal({ asset, onClose, onDone }) {
  const [f, setF] = useState({ condition: 'good', location: asset.location_id || '', notes: '' });
  const [busy, run] = useBusy();
  const submit = async (e) => {
    e.preventDefault();
    await run(() => rpc('return_asset', {
      p_asset_id: asset.id, p_condition: f.condition, p_location_id: f.location || null, p_notes: f.notes || null,
    }), `${asset.asset_tag} returned to stock`);
    onDone?.();
    onClose();
  };
  return (
    <Modal title={`Return ${asset.asset_tag}`} onClose={onClose}
      footer={<Footer onClose={onClose} busy={busy} label="Confirm return" form="return-form" />}>
      <form id="return-form" className="grid-form one" onSubmit={submit}>
        <p className="muted small">Currently with <b>{asset.employee_name || asset.employee_email}</b> ({asset.employee_email})</p>
        <Field label="Condition">
          <select value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value })}>
            <option value="good">Good — back to available stock</option>
            <option value="damaged">Damaged</option>
            <option value="in_repair">Needs repair</option>
          </select>
        </Field>
        <Field label="Return to location">
          <LocationSelect value={f.location} onChange={(v) => setF({ ...f, location: v })} allLabel="— Keep current —" />
        </Field>
        <Field label="Notes"><textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </form>
    </Modal>
  );
}

export function TransferModal({ asset, onClose, onDone }) {
  const [f, setF] = useState({ company: asset.company_code, location: asset.location_id || '', notes: '' });
  const [busy, run] = useBusy();
  const submit = async (e) => {
    e.preventDefault();
    await run(() => rpc('transfer_asset', {
      p_asset_id: asset.id, p_to_company: f.company, p_to_location: f.location || null, p_notes: f.notes || null,
    }), `${asset.asset_tag} transferred`);
    onDone?.();
    onClose();
  };
  return (
    <Modal title={`Transfer ${asset.asset_tag}`} onClose={onClose}
      footer={<Footer onClose={onClose} busy={busy} label="Transfer" form="transfer-form" />}>
      <form id="transfer-form" className="grid-form one" onSubmit={submit}>
        <p className="muted small">Moves the asset to another company (AS, CL, Shared) and/or location. An auto-generated asset ID is renumbered for the new company.</p>
        <Field label="To company"><CompanySelect value={f.company} onChange={(v) => setF({ ...f, company: v })} required /></Field>
        <Field label="To location"><LocationSelect value={f.location} onChange={(v) => setF({ ...f, location: v })} allLabel="— None —" /></Field>
        <Field label="Notes"><textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </form>
    </Modal>
  );
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Status dropdown with all statuses; Assigned also asks for the employee. */
export function StatusPicker({ value, onChange, email, onEmail, name, onName, exclude, placeholder }) {
  return (
    <>
      <select value={value} onChange={(e) => onChange(e.target.value)} required>
        {placeholder && <option value="">{placeholder}</option>}
        {Object.entries(STATUSES).filter(([k]) => k !== exclude).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
      </select>
      {value === 'assigned' && (
        <>
          <input type="email" list="employee-emails" required placeholder="Employee email *" value={email} onChange={(e) => onEmail(e.target.value)} />
          <EmployeeEmailList />
          <input placeholder="Employee name (optional)" value={name} onChange={(e) => onName(e.target.value)} />
        </>
      )}
    </>
  );
}

export function StatusModal({ asset, onClose, onDone }) {
  const exclude = asset.status === 'assigned' ? null : asset.status;
  const [f, setF] = useState({ status: '', email: '', name: '', notes: '' });
  const [busy, run] = useBusy();
  const submit = async (e) => {
    e.preventDefault();
    await run(() => rpc('change_asset_status', {
      p_asset_id: asset.id, p_status: f.status, p_email: f.email || null, p_full_name: f.name || null, p_notes: f.notes || null,
    }), f.status === 'assigned' ? `${asset.asset_tag} assigned to ${f.email}` : `${asset.asset_tag} marked ${STATUSES[f.status].label.toLowerCase()}`);
    onDone?.();
    onClose();
  };
  return (
    <Modal title={`Change status — ${asset.asset_tag}`} onClose={onClose}
      footer={<Footer onClose={onClose} busy={busy} label="Update status" form="status-form" danger={['lost', 'retired'].includes(f.status)} />}>
      <form id="status-form" className="grid-form one" onSubmit={submit}>
        <p className="muted small">Current status: <b>{STATUSES[asset.status]?.label}</b>{asset.status === 'assigned' && <> to {asset.employee_name || asset.employee_email}</>}</p>
        {asset.status === 'assigned' && f.status && f.status !== 'assigned' && (
          <p className="callout">This asset will be taken back from {asset.employee_email} and marked {STATUSES[f.status].label.toLowerCase()}.</p>
        )}
        <Field label="New status">
          <StatusPicker value={f.status} onChange={(v) => setF({ ...f, status: v })} exclude={exclude} placeholder="Select status…"
            email={f.email} onEmail={(v) => setF({ ...f, email: v })} name={f.name} onName={(v) => setF({ ...f, name: v })} />
        </Field>
        <Field label="Reason / notes"><textarea rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </form>
    </Modal>
  );
}

/** Renders whichever action modal is active: { type, asset } */
export function AssetActionModal({ action, onClose, onDone }) {
  if (!action) return null;
  const props = { asset: action.asset, onClose, onDone };
  switch (action.type) {
    case 'assign': return <AssignModal {...props} />;
    case 'return': return <ReturnModal {...props} />;
    case 'transfer': return <TransferModal {...props} />;
    case 'status': return <StatusModal {...props} />;
    case 'edit': return <AssetFormModal {...props} />;
    case 'delete': return <DeleteAssetsModal assets={[action.asset]} onClose={onClose} onDone={onDone} />;
    default: return null;
  }
}

export function assetActions(asset) {
  const a = [];
  if (asset.status === 'available') a.push({ type: 'assign', label: 'Assign' });
  if (asset.status === 'assigned') a.push({ type: 'return', label: 'Return' });
  if (!['assigned', 'lost', 'retired'].includes(asset.status)) a.push({ type: 'transfer', label: 'Transfer' });
  a.push({ type: 'status', label: 'Status' });
  a.push({ type: 'edit', label: 'Edit' });
  if (asset.status !== 'assigned') a.push({ type: 'delete', label: 'Delete' });
  return a;
}

const BULK_FIELDS = [
  { key: 'company_code', label: 'Company', type: 'company' },
  { key: 'category_id', label: 'Category', type: 'category', hint: 'Auto-generated asset IDs are renumbered for the new category' },
  { key: 'status', label: 'Status', type: 'status' },
  { key: 'location_id', label: 'Location', type: 'location' },
  { key: 'brand', label: 'Brand' },
  { key: 'model', label: 'Model' },
  { key: 'supplier', label: 'Supplier' },
  { key: 'purchase_date', label: 'Purchase date', type: 'date' },
  { key: 'purchase_cost', label: 'Purchase cost', type: 'number' },
  { key: 'warranty_end', label: 'Warranty end', type: 'date' },
  { key: 'notes', label: 'Notes', type: 'textarea' },
];

/** Edit the common fields of several assets at once. Only ticked fields are changed. */
export function BulkEditModal({ assets, onClose, onDone }) {
  const toast = useToast();
  const [on, setOn] = useState({});
  const [val, setVal] = useState({});
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState(null);
  const tick = (k, v) => setOn((s) => ({ ...s, [k]: v }));
  const set = (k) => (v) => { setVal((s) => ({ ...s, [k]: v?.target ? v.target.value : v })); tick(k, true); };

  const submit = async (e) => {
    e.preventDefault();
    const changes = Object.fromEntries(BULK_FIELDS.filter((f) => on[f.key]).map((f) => [f.key, val[f.key] ?? '']));
    if (!Object.keys(changes).length) return toast.error('Tick at least one field to change');
    if ('company_code' in changes && !changes.company_code) return toast.error('Choose a company');
    if ('category_id' in changes && !changes.category_id) return toast.error('Choose a category');
    if ('status' in changes && !changes.status) return toast.error('Choose a status');
    if (changes.status === 'assigned') {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test((val.employee_email || '').trim())) return toast.error('Enter the employee email to assign to');
      changes.employee_email = val.employee_email.trim().toLowerCase();
      changes.employee_name = (val.employee_name || '').trim();
    }
    setBusy(true);
    try {
      const res = await rpc('bulk_update_assets', { p_ids: assets.map((a) => a.id), p_changes: changes });
      const ok = res.filter((r) => r.ok).length;
      toast[ok === res.length ? 'success' : 'info'](`${ok} of ${res.length} assets updated`);
      onDone?.();
      if (ok === res.length && !res.some((r) => r.old_tag !== r.asset_tag)) onClose();
      else setResults(res);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  const input = (f) => {
    const v = val[f.key] ?? '';
    switch (f.type) {
      case 'company': return <CompanySelect value={v} onChange={set(f.key)} required={false} allLabel="Select company…" />;
      case 'category': return <CategorySelect value={v} onChange={set(f.key)} allLabel="Select category…" />;
      case 'location': return <LocationSelect value={v} onChange={set(f.key)} allLabel="— None —" />;
      case 'status': return (
        <>
          <select value={v} onChange={set(f.key)}>
            <option value="">Select status…</option>
            {Object.entries(STATUSES).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
          </select>
          {v === 'assigned' && (
            <>
              <input type="email" list="employee-emails" placeholder="Employee email *" value={val.employee_email || ''}
                onChange={(e) => setVal((s) => ({ ...s, employee_email: e.target.value }))} />
              <EmployeeEmailList />
              <input placeholder="Employee name (optional)" value={val.employee_name || ''}
                onChange={(e) => setVal((s) => ({ ...s, employee_name: e.target.value }))} />
            </>
          )}
          {v && v !== 'assigned' && <span className="field-hint">Assigned assets are returned (unassigned) into this status</span>}
        </>
      );
      case 'textarea': return <textarea rows={2} value={v} onChange={set(f.key)} placeholder="Blank clears it" />;
      default: return <input type={f.type || 'text'} step={f.type === 'number' ? '0.01' : undefined} value={v} onChange={set(f.key)} placeholder="Blank clears it" />;
    }
  };

  if (results) {
    const changed = results.filter((r) => r.ok && r.old_tag !== r.asset_tag);
    const failed = results.filter((r) => !r.ok);
    return (
      <Modal title="Bulk edit result" onClose={onClose} footer={<button className="btn btn-primary" onClick={onClose}>Done</button>}>
        <p><b className="ok-text">{results.length - failed.length}</b> updated · <b className="err-text">{failed.length}</b> failed</p>
        {changed.length > 0 && (<><h4>New asset IDs</h4><ul className="small">{changed.map((r) => <li key={r.id}>{r.old_tag} → <b>{r.asset_tag}</b></li>)}</ul></>)}
        {failed.length > 0 && (<><h4>Not updated</h4><ul className="small err-text">{failed.map((r) => <li key={r.id}>{r.old_tag}: {r.error}</li>)}</ul></>)}
      </Modal>
    );
  }

  return (
    <Modal title={`Edit ${assets.length} asset${assets.length === 1 ? '' : 's'}`} onClose={onClose} wide
      footer={<Footer onClose={onClose} busy={busy} label={`Update ${assets.length} asset${assets.length === 1 ? '' : 's'}`} form="bulk-form" />}>
      <form id="bulk-form" className="bulk-fields" onSubmit={submit}>
        <p className="muted small">Tick the fields to change. Unticked fields keep each asset’s current value.</p>
        {BULK_FIELDS.map((f) => (
          <div key={f.key} className={`bulk-field ${on[f.key] ? 'on' : ''}`}>
            <label className="check"><input type="checkbox" checked={Boolean(on[f.key])} onChange={(e) => tick(f.key, e.target.checked)} /> {f.label}</label>
            <div>{input(f)}{f.hint && <span className="field-hint">{f.hint}</span>}</div>
          </div>
        ))}
      </form>
    </Modal>
  );
}

/** Confirm and delete one or more assets. Assigned assets must be returned first. */
export function DeleteAssetsModal({ assets, onClose, onDone }) {
  const [busy, run] = useBusy();
  const assigned = assets.filter((a) => a.status === 'assigned');
  const submit = async (e) => {
    e.preventDefault();
    const n = await run(() => rpc('delete_assets', { p_ids: assets.map((a) => a.id) }),
      assets.length === 1 ? `${assets[0].asset_tag} deleted` : `${assets.length} assets deleted`);
    onDone?.(n);
    onClose();
  };
  return (
    <Modal title={`Delete ${assets.length} asset${assets.length === 1 ? '' : 's'}?`} onClose={onClose}
      footer={<Footer onClose={onClose} busy={busy} label="Delete permanently" form="delete-form" danger />}>
      <form id="delete-form" onSubmit={submit}>
        <p>This permanently removes {assets.length === 1 ? <b>{assets[0].asset_tag}</b> : <><b>{assets.length}</b> assets</>} and {assets.length === 1 ? 'its' : 'their'} history. It cannot be undone.</p>
        <p className="muted small">To keep the history, change the status to <b>Retired</b> instead.</p>
        {assigned.length > 0 && <p className="callout error">Return these first: {assigned.map((a) => a.asset_tag).join(', ')}</p>}
      </form>
    </Modal>
  );
}
