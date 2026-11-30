import { useMemo, useState } from 'react';
import { FileSpreadsheet, Upload, Download, CheckCircle2, XCircle } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import DataTable from '../components/DataTable';
import { CompanySelect, Field } from '../components/Selects';
import { useCompany } from '../context/CompanyContext';
import { useLookups } from '../context/LookupsContext';
import { useToast } from '../context/ToastContext';
import { readSpreadsheet, downloadStockTemplate, downloadAssignTemplate, exportCSV } from '../lib/export';
import { rpc } from '../lib/data';
import { isoDay } from '../lib/format';

const norm = (h) => String(h).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const headerMap = (aliases) => Object.fromEntries(Object.entries(aliases).flatMap(([k, list]) => list.map((a) => [a, k])));
const toCell = (v) => (v instanceof Date ? isoDay(v) : v == null ? '' : String(v).trim());
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const findCategory = (categories, name) =>
  name && categories.find((c) => c.name.toLowerCase() === name.toLowerCase() || c.code === name.toUpperCase());

/** Flags rows that repeat an asset ID or a category+serial pair already seen earlier in the file. */
function flagDuplicates(rows, serialKey) {
  const seenTag = new Map();
  const seenSerial = new Map();
  rows.forEach((r) => {
    const t = r.asset_tag?.toUpperCase();
    const s = r.serial_number && serialKey(r);
    if (t) { if (seenTag.has(t)) r._errors.push(`Duplicate asset ID (row ${seenTag.get(t)})`); else seenTag.set(t, r._row); }
    if (s) { if (seenSerial.has(s)) r._errors.push(`Duplicate serial (row ${seenSerial.get(s)})`); else seenSerial.set(s, r._row); }
  });
}

const MODES = {
  stock: {
    label: 'Add stock',
    rpc: 'bulk_import_stock',
    template: downloadStockTemplate,
    help: 'Columns: company, category, brand, model, serial_number. Any cell can be blank: a blank company uses the default below, a blank category becomes “Other”, and brand, model and serial are optional. Every row goes into stock as available.',
    aliases: {
      company: ['company', 'company_code', 'entity'],
      category: ['category', 'type', 'asset_type', 'item'],
      brand: ['brand', 'make', 'manufacturer'],
      model: ['model'],
      serial_number: ['serial_number', 'serial', 'serial_no', 'sn', 's_n'],
      asset_tag: ['asset_tag', 'asset_id', 'tag', 'asset_no', 'asset_number'],
      location: ['location', 'site', 'store'],
      notes: ['notes', 'note', 'comments', 'remarks'],
    },
    prepare(rows, { defaultCompany, companies, categories }) {
      const out = rows.map((raw) => {
        const r = { ...raw, _errors: [], _notes: [] };
        r.company = r.company || defaultCompany;
        if (!companies.some((c) => c.code === r.company)) r._errors.push(`Company must be ${companies.map((c) => c.code).join(' or ')}`);
        const cat = findCategory(categories, r.category);
        r._category = cat?.name || r.category || 'Other';
        if (!r.category) r._notes.push('No category, saved as Other');
        else if (!cat) r._notes.push(`New category “${r.category}” will be created`);
        return r;
      });
      flagDuplicates(out, (r) => `${r._category.toLowerCase()}|${r.serial_number.toLowerCase()}`);
      return out;
    },
    columns: [
      { key: 'company', label: 'Company' },
      { key: '_category', label: 'Category' },
      { key: 'brand', label: 'Brand' },
      { key: 'model', label: 'Model' },
      { key: 'serial_number', label: 'Serial', render: (r) => r.serial_number || <span className="muted">—</span> },
    ],
    button: (n) => `Add ${n} to stock`,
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
    prepare(rows, { defaultCompany, companies, categories }) {
      const out = rows.map((raw) => {
        const r = { ...raw, _errors: [], _notes: [] };
        r.employee_email = r.employee_email.toLowerCase();
        if (!r.employee_email) r._errors.push('Employee email is required');
        else if (!EMAIL.test(r.employee_email)) r._errors.push('Invalid email');
        if (r.company && !companies.some((c) => c.code === r.company)) r._errors.push(`Company must be ${companies.map((c) => c.code).join(' or ')}`);
        if (r.category && !findCategory(categories, r.category)) r._errors.push(`Unknown category “${r.category}”`);
        if (r.asset_tag) r._pick = r.asset_tag.toUpperCase();
        else if (r.serial_number) r._pick = `S/N ${r.serial_number}`;
        else if (r.category) {
          r.company = r.company || defaultCompany;
          r._pick = `Next available ${findCategory(categories, r.category)?.name || r.category} (${r.company})`;
        } else r._errors.push('Give an asset ID, a serial number, or a category');
        return r;
      });
      flagDuplicates(out, (r) => `${r.category.toLowerCase()}|${r.serial_number.toLowerCase()}`);
      return out;
    },
    columns: [
      { key: 'employee_email', label: 'Employee', render: (r) => <span title={r.employee_email}>{r.employee_name || r.employee_email}</span> },
      { key: '_pick', label: 'Item' },
    ],
    button: (n) => `Assign ${n} item${n === 1 ? '' : 's'}`,
  },
};

export default function Import() {
  const { companies, categories, reload: reloadLookups } = useLookups();
  const [scope] = useCompany();
  const toast = useToast();
  const [mode, setMode] = useState('stock');
  const [defaultCompany, setDefaultCompany] = useState(scope || 'AS');
  const [file, setFile] = useState(null);
  const [raw, setRaw] = useState([]);
  const [unknownCols, setUnknownCols] = useState([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState(null);
  const cfg = MODES[mode];

  const reset = () => { setRaw([]); setResults(null); setFile(null); setUnknownCols([]); };
  const switchMode = (m) => { if (!busy) { setMode(m); reset(); } };

  const rows = useMemo(
    () => cfg.prepare(raw, { defaultCompany, companies, categories }),
    [cfg, raw, defaultCompany, companies, categories],
  );
  const valid = rows.filter((r) => !r._errors.length);
  const invalid = rows.length - valid.length;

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
      setFile(f.name);
      setRaw(parsed);
    } catch (err) {
      toast.error(`Could not read file: ${err.message}`);
    }
  };

  const runUpload = async () => {
    setBusy(true);
    setProgress(0);
    const all = [];
    const CHUNK = 200;
    let sent = 0;
    try {
      for (; sent < valid.length; sent += CHUNK) {
        const chunk = valid.slice(sent, sent + CHUNK).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k === '_row' || !k.startsWith('_'))));
        all.push(...(await rpc(cfg.rpc, { p_rows: chunk })));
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
    toast[ok === all.length ? 'success' : 'info'](`${ok} of ${all.length} rows ${mode === 'stock' ? 'added to stock' : 'assigned'}`);
  };

  // Server failures plus rows skipped in the preview, so every problem row is listed with its reason.
  const skipped = rows.filter((r) => r._errors.length).map((r) => ({ row: r._row, ok: false, error: `Skipped: ${r._errors.join('; ')}` }));
  const failed = results ? [...results.filter((r) => !r.ok), ...skipped].sort((a, b) => a.row - b.row) : [];

  return (
    <div className="page">
      <PageHeader title="Bulk upload" subtitle="Add items to stock, or assign stock to employees, from Excel (.xlsx) or CSV">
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
          <Field label="Default company for blank cells">
            <CompanySelect value={defaultCompany} onChange={setDefaultCompany} required />
          </Field>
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
              <h3>Preview</h3>
              <span className="small"><span className="ok-text">{valid.length} ready</span>{invalid > 0 && <> · <span className="err-text">{invalid} with errors (will be skipped)</span></>}</span>
            </div>
            <button className="btn btn-primary" disabled={busy || !valid.length} onClick={runUpload}>
              {busy ? `Uploading ${progress}/${valid.length}…` : cfg.button(valid.length)}
            </button>
          </div>
          <DataTable
            dense
            maxRows={500}
            rowKey="_row"
            rows={rows}
            columns={[
              { key: '_row', label: 'Row' },
              { key: '_ok', label: '', get: (r) => r._errors.length, render: (r) => (r._errors.length ? <XCircle size={16} className="err-text" /> : <CheckCircle2 size={16} className="ok-text" />) },
              ...cfg.columns,
              {
                key: '_errors', label: 'Notes', get: (r) => [...r._errors, ...r._notes].join('; '),
                render: (r) => <span className="small"><span className="err-text">{r._errors.join('; ')}</span>{r._errors.length > 0 && r._notes.length > 0 && '; '}<span className="muted">{r._notes.join('; ')}</span></span>,
              },
            ]}
          />
        </div>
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
            <b className="ok-text">{results.filter((r) => r.ok).length}</b> {mode === 'stock' ? 'added to stock' : 'assigned'}
            {' · '}<b className="err-text">{results.filter((r) => !r.ok).length}</b> failed
            {invalid > 0 && <> · <b className="err-text">{invalid}</b> skipped (errors in the file)</>}
          </p>
          <DataTable
            dense
            maxRows={1000}
            rowKey="row"
            rows={[...results, ...skipped].sort((a, b) => a.row - b.row)}
            columns={[
              { key: 'row', label: 'Row' },
              { key: 'ok', label: '', render: (r) => (r.ok ? <CheckCircle2 size={16} className="ok-text" /> : <XCircle size={16} className="err-text" />) },
              { key: 'asset_tag', label: 'Asset ID' },
              ...(mode === 'assign' ? [{ key: 'employee_email', label: 'Assigned to' }] : []),
              { key: 'error', label: 'Error', render: (r) => <span className="err-text small">{r.error}</span> },
            ]}
          />
        </div>
      )}
    </div>
  );
}
