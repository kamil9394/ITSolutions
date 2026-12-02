import { useMemo, useState } from 'react';
import { FileSpreadsheet, Upload, Download, CheckCircle2, XCircle, X } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import DataTable from '../components/DataTable';
import Modal from '../components/Modal';
import { CompanySelect, Field } from '../components/Selects';
import { useCompany } from '../context/CompanyContext';
import { useLookups } from '../context/LookupsContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { readSpreadsheet, downloadStockTemplate, downloadAssignTemplate, exportCSV } from '../lib/export';
import { fetchAll, rpc } from '../lib/data';
import { isoDay } from '../lib/format';
import { STATUSES } from '../lib/constants';

const norm = (h) => String(h).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const headerMap = (aliases) => Object.fromEntries(Object.entries(aliases).flatMap(([k, list]) => list.map((a) => [a, k])));
const toCell = (v) => (v instanceof Date ? isoDay(v) : v == null ? '' : String(v).trim());
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const lc = (v) => String(v || '').trim().toLowerCase();
const normStatus = (v) => lc(v).replace(/[\s-]+/g, '_');
const statusLabel = (v) => STATUSES[v]?.label || v;

const findCategory = (categories, name) =>
  name && categories.find((c) => c.name.toLowerCase() === name.toLowerCase() || c.code === name.toUpperCase());

/** Same matching as the database: asset ID first, then serial (narrowed by category if the serial is in several). */
function matchExisting(r, existing) {
  if (!existing) return {};
  const tag = r.asset_tag.trim().toUpperCase();
  if (tag && existing.byTag.has(tag)) return { asset: existing.byTag.get(tag) };
  const list = r.serial_number ? existing.bySerial.get(lc(r.serial_number)) : null;
  if (!list?.length) return {};
  if (list.length === 1) return { asset: list[0] };
  const cat = lc(r.category);
  const hit = cat && list.find((a) => lc(a.category_name) === cat || lc(a.category_code) === cat);
  return hit ? { asset: hit } : { error: `Serial exists in ${list.length} categories, fill in the category to pick one` };
}

const MODES = {
  stock: {
    label: 'Add stock',
    rpc: 'bulk_import_stock',
    template: downloadStockTemplate,
    needsExisting: true,
    help: 'Columns: company, category, brand, model, serial_number, status, employee_email. Any cell can be blank. Status can be Available, Assigned (needs employee_email), In repair, Damaged, Lost or Retired; blank keeps the current status (new items are Available). Items that already exist (same asset ID or serial number) are updated with the cells you filled in; everything else is added to stock.',
    aliases: {
      company: ['company', 'company_code', 'entity'],
      category: ['category', 'type', 'asset_type', 'item'],
      brand: ['brand', 'make', 'manufacturer'],
      model: ['model'],
      serial_number: ['serial_number', 'serial', 'serial_no', 'sn', 's_n'],
      asset_tag: ['asset_tag', 'asset_id', 'tag', 'asset_no', 'asset_number'],
      location: ['location', 'site', 'store'],
      notes: ['notes', 'note', 'comments', 'remarks'],
      status: ['status', 'state'],
      employee_email: ['employee_email', 'email', 'assigned_to_email', 'assigned_to'],
      employee_name: ['employee_name', 'employee', 'assigned_to_name', 'name'],
    },
    editable: ['category', 'company', 'brand', 'model', 'serial_number', 'status', 'employee_email'],
    prepare(rows, { defaultCompany, companies, categories, existing, updateExisting }) {
      const seenTag = new Map();
      const seenSerial = new Map();
      return rows.map((raw) => {
        const r = { ...raw, _errors: [], _notes: [], _ph: {} };
        if (r.company && !companies.some((c) => c.code === r.company)) r._errors.push(`Company must be ${companies.map((c) => c.code).join(', ')}`);
        r.status = normStatus(r.status);
        r.employee_email = lc(r.employee_email);
        if (r.status && !STATUSES[r.status]) r._errors.push(`Unknown status “${r.status}”`);
        const status = r.status || (r.employee_email ? 'assigned' : '');
        if (status === 'assigned' && !r.employee_email) r._errors.push('Assigned needs an employee email');
        if (r.employee_email && !EMAIL.test(r.employee_email)) r._errors.push('Invalid employee email');
        if (r.employee_email && status && status !== 'assigned') r._errors.push('Employee email is only for Assigned');

        const m = matchExisting(r, existing);
        if (m.error) r._errors.push(m.error);
        const tag = r.asset_tag.trim().toUpperCase();
        const serialKey = r.serial_number && `${lc(r.category || m.asset?.category_name)}|${lc(r.serial_number)}`;
        const repeat = (tag && seenTag.get(tag)) || (serialKey && seenSerial.get(serialKey));
        if (tag && !seenTag.has(tag)) seenTag.set(tag, r._row);
        if (serialKey && !seenSerial.has(serialKey)) seenSerial.set(serialKey, r._row);

        if (m.asset || repeat) {
          r._action = updateExisting ? 'update' : 'skip';
          r._target = m.asset?.asset_tag || `row ${repeat}`;
          if (repeat) r._notes.push(`Same item as row ${repeat}${updateExisting ? '; this row updates it' : '; skipped'}`);
          const a = m.asset || {};
          r._ph = { company: a.company_code, category: a.category_name, brand: a.brand, model: a.model, serial_number: a.serial_number, status: a.status, employee_email: a.employee_email };
          const cat = r.category && findCategory(categories, r.category);
          if (updateExisting && r.category && !cat) r._notes.push(`New category “${r.category}” will be created`);
          if (updateExisting && m.asset) {
            const now = { category: cat?.name || r.category, company: r.company, brand: r.brand, model: r.model, serial_number: r.serial_number, status, employee_email: r.employee_email };
            const show = (k, v) => (k === 'status' ? statusLabel(v) : v) || '—';
            r._changes = Object.entries(now)
              .filter(([k, v]) => v && lc(v) !== lc(r._ph[k]))
              .map(([k, v]) => `${LABELS[k]}: ${show(k, r._ph[k])} → ${show(k, v)}`);
            r._notes.push(r._changes.length ? r._changes.join('; ') : 'No changes');
          }
        } else {
          r._action = 'new';
          r._ph = { company: `${defaultCompany} (default)`, category: 'Other', status: status || 'available' };
          if (r.category && !findCategory(categories, r.category)) r._notes.push(`New category “${r.category}” will be created`);
        }
        return r;
      });
    },
    summary: (r) => (r._action === 'new' ? <span className="tag new">New</span>
      : r._action === 'update' ? <span className="tag update">Update existing</span>
        : <span className="tag skip">Skip (exists)</span>),
    button: (n) => `Review & import ${n} row${n === 1 ? '' : 's'}…`,
  },

  assign: {
    label: 'Assign stock',
    rpc: 'bulk_assign_stock',
    template: downloadAssignTemplate,
    help: 'Columns: employee_email (required), employee_name, and one of: asset_tag, serial_number, or company + category (assigns the next available item of that category). Only items already in stock can be assigned.',
    aliases: {
      employee_email: ['employee_email', 'email', 'assigned_to_email', 'assigned_to'],
      employee_name: ['employee_name', 'name', 'assigned_to_name', 'employee'],
      department: ['department', 'dept'],
      asset_tag: ['asset_tag', 'asset_id', 'tag', 'asset_no', 'asset_number'],
      serial_number: ['serial_number', 'serial', 'serial_no', 'sn', 's_n'],
      company: ['company', 'company_code', 'entity'],
      category: ['category', 'type', 'asset_type', 'item'],
      notes: ['notes', 'note', 'comments', 'remarks'],
    },
    editable: ['employee_email', 'employee_name', 'asset_tag', 'serial_number', 'company', 'category'],
    prepare(rows, { defaultCompany, companies, categories }) {
      const seen = new Map();
      return rows.map((raw) => {
        const r = { ...raw, _errors: [], _notes: [], _ph: {} };
        r.employee_email = r.employee_email.toLowerCase();
        if (!r.employee_email) r._errors.push('Employee email is required');
        else if (!EMAIL.test(r.employee_email)) r._errors.push('Invalid email');
        if (r.company && !companies.some((c) => c.code === r.company)) r._errors.push(`Company must be ${companies.map((c) => c.code).join(', ')}`);
        if (r.category && !findCategory(categories, r.category)) r._errors.push(`Unknown category “${r.category}”`);
        const key = r.asset_tag ? `t|${r.asset_tag.toUpperCase()}` : r.serial_number ? `s|${lc(r.category)}|${lc(r.serial_number)}` : null;
        if (key) { if (seen.has(key)) r._errors.push(`Same item as row ${seen.get(key)}`); else seen.set(key, r._row); }
        if (r.asset_tag) r._pick = r.asset_tag.toUpperCase();
        else if (r.serial_number) r._pick = `S/N ${r.serial_number}`;
        else if (r.category) {
          r.company = r.company || defaultCompany;
          r._pick = `Next available ${findCategory(categories, r.category)?.name || r.category} (${r.company})`;
        } else r._errors.push('Give an asset ID, a serial number, or a category');
        return r;
      });
    },
    summary: (r) => r._pick,
    button: (n) => `Review & assign ${n} item${n === 1 ? '' : 's'}…`,
  },
};

const LABELS = {
  company: 'Company', category: 'Category', brand: 'Brand', model: 'Model', serial_number: 'Serial', asset_tag: 'Asset ID',
  employee_email: 'Employee email', employee_name: 'Employee name', status: 'Status',
};

export default function Import() {
  const { companies, categories, reload: reloadLookups } = useLookups();
  const [scope] = useCompany();
  const toast = useToast();
  const [mode, setMode] = useState('stock');
  const [defaultCompany, setDefaultCompany] = useState(scope || 'AS');
  const [updateExisting, setUpdateExisting] = useState(true);
  const [file, setFile] = useState(null);
  const [raw, setRaw] = useState([]);
  const [existing, setExisting] = useState(null);
  const [unknownCols, setUnknownCols] = useState([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [picked, setPicked] = useState(() => new Set()); // preview rows ticked for bulk changes
  const [bulk, setBulk] = useState({ field: 'status', value: '', email: '' });
  const cfg = MODES[mode];

  const reset = () => { setRaw([]); setResults(null); setFile(null); setUnknownCols([]); setPicked(new Set()); };
  const switchMode = (m) => { if (!busy) { setMode(m); reset(); setBulk({ field: m === 'stock' ? 'status' : 'company', value: '', email: '' }); } };

  const rows = useMemo(
    () => cfg.prepare(raw, { defaultCompany, companies, categories, existing, updateExisting }),
    [cfg, raw, defaultCompany, companies, categories, existing, updateExisting],
  );
  const valid = rows.filter((r) => !r._errors.length);
  const invalid = rows.length - valid.length;
  const counts = mode === 'stock' ? valid.reduce((m, r) => ({ ...m, [r._action]: (m[r._action] || 0) + 1 }), {}) : {};

  const editCell = (rowNo, key, value) => setRaw((list) => list.map((r) => (r._row === rowNo ? { ...r, [key]: key === 'company' ? value.toUpperCase() : value } : r)));
  const removeRow = (rowNo) => {
    setRaw((list) => list.filter((r) => r._row !== rowNo));
    setPicked((p) => { const n = new Set(p); n.delete(rowNo); return n; });
  };

  // Bulk changes to ticked preview rows
  const bulkFields = mode === 'stock' ? ['status', 'category', 'company', 'brand', 'model'] : ['company', 'category'];
  const bulkField = bulkFields.includes(bulk.field) ? bulk.field : bulkFields[0];
  const togglePick = (rowNo) => setPicked((p) => { const n = new Set(p); if (n.has(rowNo)) n.delete(rowNo); else n.add(rowNo); return n; });
  const allPicked = raw.length > 0 && raw.every((r) => picked.has(r._row));
  const pickAll = () => setPicked(allPicked ? new Set() : new Set(raw.map((r) => r._row)));
  const pickErrors = () => setPicked(new Set(rows.filter((r) => r._errors.length).map((r) => r._row)));
  const applyBulk = () => {
    const value = bulkField === 'company' ? bulk.value.toUpperCase() : bulk.value;
    if (bulkField === 'status' && value === 'assigned' && !EMAIL.test(bulk.email.trim())) return toast.error('Enter the employee email to assign to');
    setRaw((list) => list.map((r) => {
      if (!picked.has(r._row)) return r;
      const next = { ...r, [bulkField]: value };
      if (bulkField === 'status') next.employee_email = value === 'assigned' ? bulk.email.trim().toLowerCase() : '';
      return next;
    }));
    toast.success(`${LABELS[bulkField]} set on ${picked.size} row${picked.size === 1 ? '' : 's'}`);
  };
  const removePicked = () => {
    setRaw((list) => list.filter((r) => !picked.has(r._row)));
    setPicked(new Set());
  };

  const loadExisting = async () => {
    const list = await fetchAll(() => supabase.from('v_assets').select('id, asset_tag, serial_number, company_code, category_name, category_code, brand, model, status, employee_email').order('id'));
    const byTag = new Map(list.map((a) => [a.asset_tag, a]));
    const bySerial = new Map();
    list.forEach((a) => a.serial_number && bySerial.set(lc(a.serial_number), [...(bySerial.get(lc(a.serial_number)) || []), a]));
    setExisting({ byTag, bySerial });
  };

  const onFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setResults(null);
    try {
      const { matrix, firstRow } = await readSpreadsheet(f);
      const map = headerMap(cfg.aliases);
      // The header row is the one (among the first 30) that names the most known columns,
      // so title rows and notes above the table (e.g. the Assets export) are skipped.
      let headerIdx = -1;
      let best = 0;
      matrix.slice(0, 30).forEach((cells, i) => {
        const hits = new Set(cells.map((c) => map[norm(c)]).filter(Boolean)).size;
        if (hits > best) { best = hits; headerIdx = i; }
      });
      if (headerIdx < 0) {
        return toast.error(`No header row found. Expected columns such as ${Object.keys(cfg.aliases).slice(0, 5).join(', ')}.`);
      }
      const headers = matrix[headerIdx].map((h) => String(h).trim());
      setUnknownCols(headers.filter((h) => h && !map[norm(h)]));
      const parsed = matrix.slice(headerIdx + 1).map((cells, i) => {
        const r = Object.fromEntries(Object.keys(cfg.aliases).map((k) => [k, '']));
        headers.forEach((h, c) => {
          const k = map[norm(h)];
          if (k && !r[k]) r[k] = toCell(cells[c]);
        });
        r.company = r.company.toUpperCase();
        r._row = firstRow + headerIdx + 1 + i;
        return r;
      }).filter((r) => Object.entries(r).some(([k, v]) => k !== '_row' && v)); // skip fully blank rows
      if (!parsed.length) return toast.error('The file has no data rows under the header');
      if (cfg.needsExisting) await loadExisting();
      setFile(f.name);
      setRaw(parsed);
    } catch (err) {
      toast.error(`Could not read file: ${err.message}`);
    }
  };

  const runUpload = async () => {
    setConfirming(false);
    setBusy(true);
    setProgress(0);
    const all = [];
    const CHUNK = 200;
    let sent = 0;
    const extra = mode === 'stock' ? { p_default_company: defaultCompany, p_update_existing: updateExisting } : {};
    try {
      for (; sent < valid.length; sent += CHUNK) {
        const chunk = valid.slice(sent, sent + CHUNK).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k === '_row' || !k.startsWith('_'))));
        all.push(...(await rpc(cfg.rpc, { p_rows: chunk, ...extra })));
        setProgress(Math.min(valid.length, sent + CHUNK));
      }
    } catch (e) {
      setBusy(false);
      const msg = e?.message || String(e);
      if (!all.length) return toast.error(`Upload failed, nothing was saved: ${msg}`); // stay on the preview
      toast.error(msg);
      valid.slice(sent).forEach((r) => all.push({ row: r._row, ok: false, error: `Not uploaded: ${msg}` }));
    }
    setBusy(false);
    const ok = all.filter((r) => r.ok).length;
    setResults(all);
    reloadLookups();
    if (cfg.needsExisting) loadExisting().catch(() => {});
    toast[ok === all.length ? 'success' : 'info'](`${ok} of ${all.length} rows done`);
  };

  // Server failures plus rows skipped in the preview, so every problem row is listed with its reason.
  const skipped = rows.filter((r) => r._errors.length).map((r) => ({ row: r._row, ok: false, error: `Skipped: ${r._errors.join('; ')}` }));
  const failed = results ? [...results.filter((r) => !r.ok), ...skipped].sort((a, b) => a.row - b.row) : [];
  const done = (action) => results?.filter((r) => r.ok && (action ? r.action === action : true)).length || 0;

  return (
    <div className="page">
      <PageHeader title="Bulk upload" subtitle="Add or update stock, or assign stock to employees, from Excel (.xlsx) or CSV">
        <button className="btn btn-ghost" onClick={cfg.template}><Download size={16} /> {cfg.label} template</button>
      </PageHeader>

      <div className="status-tabs">
        {Object.entries(MODES).map(([k, m]) => (
          <button key={k} className={mode === k ? 'on' : ''} disabled={busy} onClick={() => switchMode(k)}>{m.label}</button>
        ))}
      </div>

      <div className="card dropzone">
        <FileSpreadsheet size={36} />
        <div>
          <b>{file || 'Choose a spreadsheet'}</b>
          <p className="muted small">{cfg.help}</p>
          <div className="grid-form">
            <Field label={mode === 'stock' ? 'Company for new items with a blank company' : 'Company when picking by category'}>
              <CompanySelect value={defaultCompany} onChange={setDefaultCompany} required />
            </Field>
            {mode === 'stock' && (
              <Field label="Items that already exist">
                <div className="radio-row">
                  <label className="check"><input type="radio" checked={updateExisting} onChange={() => setUpdateExisting(true)} /> Update them</label>
                  <label className="check"><input type="radio" checked={!updateExisting} onChange={() => setUpdateExisting(false)} /> Skip them</label>
                </div>
              </Field>
            )}
          </div>
        </div>
        <label className="btn btn-primary">
          <Upload size={16} /> Select file
          <input type="file" accept=".xlsx,.xls,.csv" hidden onChange={onFile} />
        </label>
      </div>

      {unknownCols.length > 0 && <div className="callout">Ignored columns: {unknownCols.join(', ')}</div>}

      {rows.length > 0 && !results && (
        <div className="card flush">
          <div className="card-head pad">
            <div>
              <h3>Review and edit before importing</h3>
              <p className="muted small">Nothing is saved yet. Change any cell, remove rows with ×, then click the button to confirm.</p>
              <span className="small">
                <span className="ok-text">{valid.length} ready</span>
                {mode === 'stock' && valid.length > 0 && <span className="muted"> ({[['new', 'new'], ['update', 'to update'], ['skip', 'to skip']].filter(([k]) => counts[k]).map(([k, l]) => `${counts[k]} ${l}`).join(', ')})</span>}
                {invalid > 0 && <> · <span className="err-text">{invalid} with errors (fix the cells or they will be skipped)</span></>}
              </span>
            </div>
            <button className="btn btn-primary" disabled={busy || !valid.length} onClick={() => setConfirming(true)}>
              {busy ? `Uploading ${progress}/${valid.length}…` : cfg.button(valid.length)}
            </button>
          </div>
          {picked.size > 0 && (
            <div className="bulk-bar pad-x">
              <b>{picked.size} row{picked.size === 1 ? '' : 's'} selected</b>
              <span className="muted">Set</span>
              <select value={bulkField} onChange={(e) => setBulk({ field: e.target.value, value: '', email: '' })} aria-label="Field to set">
                {bulkFields.map((k) => <option key={k} value={k}>{LABELS[k]}</option>)}
              </select>
              <span className="muted">to</span>
              {bulkField === 'status' ? (
                <select value={bulk.value} onChange={(e) => setBulk({ ...bulk, value: e.target.value })} aria-label="Status">
                  <option value="">Blank (keep current / Available)</option>
                  {Object.entries(STATUSES).map(([k, st]) => <option key={k} value={k}>{st.label}</option>)}
                </select>
              ) : bulkField === 'company' ? (
                <select value={bulk.value} onChange={(e) => setBulk({ ...bulk, value: e.target.value })} aria-label="Company">
                  <option value="">Blank</option>
                  {companies.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                </select>
              ) : (
                <>
                  <input className="bulk-input" list={bulkField === 'category' ? 'import-categories' : undefined} value={bulk.value}
                    placeholder={`${LABELS[bulkField]} (blank clears)`} onChange={(e) => setBulk({ ...bulk, value: e.target.value })} aria-label={LABELS[bulkField]} />
                  <datalist id="import-categories">{categories.map((c) => <option key={c.id} value={c.name} />)}</datalist>
                </>
              )}
              {bulkField === 'status' && bulk.value === 'assigned' && (
                <input className="bulk-input" type="email" placeholder="Employee email *" value={bulk.email} onChange={(e) => setBulk({ ...bulk, email: e.target.value })} aria-label="Employee email" />
              )}
              <button className="btn btn-xs btn-primary" onClick={applyBulk}>Apply</button>
              <span className="spacer" />
              <button className="btn btn-xs btn-ghost danger-text" onClick={removePicked}>Remove rows</button>
              <button className="icon-btn" title="Clear selection" aria-label="Clear selection" onClick={() => setPicked(new Set())}><X size={16} /></button>
            </div>
          )}
          {picked.size === 0 && invalid > 0 && (
            <div className="pad-x small"><button className="btn btn-xs btn-ghost" onClick={pickErrors}>Select the {invalid} row{invalid === 1 ? '' : 's'} with errors</button></div>
          )}
          <DataTable
            dense
            maxRows={500}
            rowKey="_row"
            rows={rows}
            columns={[
              {
                key: '_sel', sortable: false,
                label: <input type="checkbox" aria-label="Select all rows" checked={allPicked} onChange={pickAll} />,
                render: (r) => <input type="checkbox" aria-label={`Select row ${r._row}`} checked={picked.has(r._row)} onChange={() => togglePick(r._row)} />,
              },
              { key: '_row', label: 'Row' },
              { key: '_ok', label: '', get: (r) => r._errors.length, render: (r) => (r._errors.length ? <XCircle size={16} className="err-text" /> : <CheckCircle2 size={16} className="ok-text" />) },
              { key: '_summary', label: mode === 'stock' ? 'Action' : 'Item', get: (r) => r._action || r._pick, render: cfg.summary },
              ...cfg.editable.map((k) => ({
                key: k, label: LABELS[k],
                render: (r) => (k === 'status' && mode === 'stock' ? (
                  <select className="cell-input" value={STATUSES[r.status] ? r.status : ''} aria-label={`Status, row ${r._row}`}
                    onChange={(e) => editCell(r._row, k, e.target.value)}>
                    <option value="">{r._action === 'new' ? 'Available' : `Keep (${statusLabel(r._ph.status) || '—'})`}</option>
                    {Object.entries(STATUSES).map(([v, s]) => <option key={v} value={v}>{s.label}</option>)}
                  </select>
                ) : (
                  <input className="cell-input" value={r[k]} placeholder={r._ph[k] || ''} aria-label={`${LABELS[k]}, row ${r._row}`}
                    onChange={(e) => editCell(r._row, k, e.target.value)} />
                )),
              })),
              {
                key: '_errors', label: 'Notes', get: (r) => [...r._errors, ...r._notes].join('; '),
                render: (r) => <span className="small"><span className="err-text">{r._errors.join('; ')}</span>{r._errors.length > 0 && r._notes.length > 0 && '; '}<span className="muted">{r._notes.join('; ')}</span></span>,
              },
              { key: '_rm', label: '', sortable: false, render: (r) => <button className="icon-btn" title="Remove row" aria-label={`Remove row ${r._row}`} onClick={() => removeRow(r._row)}><X size={14} /></button> },
            ]}
          />
        </div>
      )}

      {confirming && (
        <Modal title={mode === 'stock' ? 'Confirm stock import' : 'Confirm assignments'} onClose={() => setConfirming(false)}
          footer={<>
            <button className="btn btn-ghost" onClick={() => setConfirming(false)}>Back to editing</button>
            <button className="btn btn-primary" onClick={runUpload}>Confirm {mode === 'stock' ? 'import' : 'assign'}</button>
          </>}>
          {mode === 'stock' ? (
            <ul className="confirm-list">
              {counts.new > 0 && <li><span className="tag new">New</span> <b>{counts.new}</b> item{counts.new === 1 ? '' : 's'} will be added to stock</li>}
              {counts.update > 0 && <li><span className="tag update">Update existing</span> <b>{counts.update}</b> existing item{counts.update === 1 ? '' : 's'} will be updated</li>}
              {counts.skip > 0 && <li><span className="tag skip">Skip (exists)</span> <b>{counts.skip}</b> already exist and will be left as they are</li>}
              {invalid > 0 && <li className="err-text"><b>{invalid}</b> row{invalid === 1 ? '' : 's'} with errors will not be imported</li>}
            </ul>
          ) : (
            <p><b>{valid.length}</b> item{valid.length === 1 ? '' : 's'} will be assigned{invalid > 0 && <>, <span className="err-text"><b>{invalid}</b> row{invalid === 1 ? '' : 's'} with errors will be skipped</span></>}.</p>
          )}
          {mode === 'stock' && valid.some((r) => r._changes?.length) && (
            <>
              <h4>Changes to existing items</h4>
              <ul className="small confirm-changes">
                {valid.filter((r) => r._changes?.length).slice(0, 50).map((r) => <li key={r._row}>Row {r._row}: {r._changes.join('; ')}</li>)}
              </ul>
            </>
          )}
        </Modal>
      )}

      {results && (
        <div className="card">
          <div className="card-head">
            <h3>Upload result</h3>
            <div className="page-actions">
              {failed.length > 0 && (
                <button className="btn btn-ghost" onClick={() => exportCSV(`${mode}_upload_errors`, [{ title: 'Errors', columns: [{ key: 'row', label: 'Row' }, { key: 'error', label: 'Error' }], rows: failed }])}>
                  Download errors
                </button>
              )}
              <button className="btn" onClick={reset}>Upload another file</button>
            </div>
          </div>
          <p>
            {mode === 'stock'
              ? <><b className="ok-text">{done('added')}</b> added · <b className="ok-text">{done('updated')}</b> updated · {done('unchanged')} unchanged · {done('skipped')} skipped (already existed)</>
              : <><b className="ok-text">{done()}</b> assigned</>}
            {' · '}<b className="err-text">{results.filter((r) => !r.ok).length}</b> failed
            {invalid > 0 && <> · <b className="err-text">{invalid}</b> not sent (errors in the file)</>}
          </p>
          <DataTable
            dense
            maxRows={1000}
            rowKey="row"
            rows={[...results, ...skipped].sort((a, b) => a.row - b.row)}
            columns={[
              { key: 'row', label: 'Row' },
              { key: 'ok', label: '', render: (r) => (r.ok ? <CheckCircle2 size={16} className="ok-text" /> : <XCircle size={16} className="err-text" />) },
              ...(mode === 'stock' ? [{ key: 'action', label: 'Result' }] : []),
              { key: 'asset_tag', label: 'Asset ID', render: (r) => (r.old_tag && r.old_tag !== r.asset_tag ? <>{r.old_tag} → <b>{r.asset_tag}</b></> : r.asset_tag) },
              ...(mode === 'assign' ? [{ key: 'employee_email', label: 'Assigned to' }] : []),
              { key: 'error', label: 'Error', render: (r) => <span className="err-text small">{r.error}</span> },
            ]}
          />
        </div>
      )}
    </div>
  );
}
