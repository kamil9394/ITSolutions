import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, Search, Download, Pencil, Trash2, X } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import DataTable from '../components/DataTable';
import Badge from '../components/Badge';
import { CompanySelect, CategorySelect, LocationSelect, StatusSelect } from '../components/Selects';
import { AssetFormModal, AssetActionModal, assetActions, BulkEditModal, DeleteAssetsModal } from '../components/AssetModals';
import { useCompany } from '../context/CompanyContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useAsync } from '../hooks/useAsync';
import { useRealtime } from '../hooks/useRealtime';
import { supabase } from '../lib/supabase';
import { applyAssetFilters, fetchAll } from '../lib/data';
import { exportXLSX } from '../lib/export';
import { STATUSES } from '../lib/constants';
import { fmtDate } from '../lib/format';

const PAGE = 50;

const searchFilter = (q, term) => {
  const t = term.trim().replace(/[,()]/g, ' ');
  if (!t) return q;
  return q.or(['asset_tag', 'serial_number', 'brand', 'model', 'employee_email', 'employee_name'].map((c) => `${c}.ilike.%${t}%`).join(','));
};

export default function Assets() {
  const [company, setCompany] = useCompany();
  const [params, setParams] = useSearchParams();
  const { isAdmin } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [f, setF] = useState({ category: '', location: '', status: params.get('status') || '' });
  const [term, setTerm] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(0);
  const [adding, setAdding] = useState(false);
  const [action, setAction] = useState(null);
  const [selected, setSelected] = useState(() => new Map()); // id → asset row, kept across pages
  const [bulk, setBulk] = useState(null); // 'edit' | 'delete'
  const [selectingAll, setSelectingAll] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(term), 300);
    return () => clearTimeout(t);
  }, [term]);
  useEffect(() => setPage(0), [company, f, debounced]);
  useEffect(() => {
    const s = params.get('status') || '';
    setF((x) => (x.status === s ? x : { ...x, status: s }));
  }, [params]);

  const filters = { ...f, company };
  const { data, loading, reload } = useAsync(async () => {
    let q = applyAssetFilters(supabase.from('v_assets').select('*', { count: 'exact' }), filters);
    q = searchFilter(q, debounced).order('created_at', { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1);
    const { data: rows, count, error } = await q;
    if (error) throw error;
    return { rows, count };
  }, [company, f.category, f.location, f.status, debounced, page]);

  useRealtime(['assets'], () => reload(true));

  const pageRows = data?.rows || [];
  const allOnPage = pageRows.length > 0 && pageRows.every((r) => selected.has(r.id));
  const toggleRow = (r) => setSelected((m) => { const n = new Map(m); if (n.has(r.id)) n.delete(r.id); else n.set(r.id, r); return n; });
  const togglePage = () => setSelected((m) => {
    const n = new Map(m);
    pageRows.forEach((r) => (allOnPage ? n.delete(r.id) : n.set(r.id, r)));
    return n;
  });
  const selectAllMatching = async () => {
    setSelectingAll(true);
    try {
      const rows = await fetchAll(() => searchFilter(applyAssetFilters(supabase.from('v_assets').select('*'), filters), debounced).order('asset_tag'));
      setSelected(new Map(rows.map((r) => [r.id, r])));
    } catch (e) {
      toast.error(e);
    } finally {
      setSelectingAll(false);
    }
  };
  const afterBulk = () => { setSelected(new Map()); reload(true); };

  const setStatus = (s) => {
    setF({ ...f, status: s });
    const p = new URLSearchParams(params);
    if (s) p.set('status', s); else p.delete('status');
    setParams(p, { replace: true });
  };

  const exportAll = async () => {
    try {
      const rows = await fetchAll(() => searchFilter(applyAssetFilters(supabase.from('v_assets').select('*'), filters), debounced).order('asset_tag'));
      exportXLSX('Assets', [{ title: 'Assets', columns: exportCols, rows }], {
        filters: { Company: company || 'DSV (all)', Status: f.status && STATUSES[f.status].label, Search: debounced },
      });
    } catch (e) {
      toast.error(e);
    }
  };

  const columns = [
    ...(isAdmin ? [{
      key: '_sel', sortable: false,
      label: <input type="checkbox" aria-label="Select all on this page" checked={allOnPage} onChange={togglePage} />,
      render: (r) => <input type="checkbox" aria-label={`Select ${[r.category_name, r.brand, r.model, r.serial_number].filter(Boolean).join(' ')}`} checked={selected.has(r.id)} onClick={(e) => e.stopPropagation()} onChange={() => toggleRow(r)} />,
    }] : []),
    { key: 'category_name', label: 'Category', render: (r) => <b>{r.category_name}</b> },
    { key: 'company_code', label: 'Co.' },
    { key: 'model', label: 'Brand / Model', get: (r) => [r.brand, r.model].filter(Boolean).join(' ') },
    { key: 'serial_number', label: 'Serial', render: (r) => r.serial_number || <span className="muted">—</span> },
    { key: 'status', label: 'Status', render: (r) => <Badge value={r.status} /> },
    { key: 'employee_email', label: 'Assigned to', render: (r) => r.employee_email ? <span title={r.employee_email}>{r.employee_name || r.employee_email}</span> : '' },
    { key: 'location_name', label: 'Location' },
    ...(isAdmin ? [{
      key: '_actions', label: '', sortable: false,
      render: (r) => (
        <div className="row-actions" onClick={(e) => e.stopPropagation()}>
          {assetActions(r).filter((a) => ['assign', 'return', 'status'].includes(a.type)).map((a) => (
            <button key={a.type} className="btn btn-xs" onClick={() => setAction({ type: a.type, asset: r })}>{a.label}</button>
          ))}
        </div>
      ),
    }] : []),
  ];

  const total = data?.count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));

  return (
    <div className="page">
      <PageHeader title="Assets" subtitle={`${total.toLocaleString()} assets${company ? ` in ${company}` : ''}`}>
        <button className="btn btn-ghost" onClick={exportAll}><Download size={16} /> Export</button>
        {isAdmin && <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={16} /> Add asset</button>}
      </PageHeader>

      <div className="status-tabs">
        <button className={!f.status ? 'on' : ''} onClick={() => setStatus('')}>All</button>
        {Object.entries(STATUSES).map(([k, v]) => (
          <button key={k} className={f.status === k ? 'on' : ''} onClick={() => setStatus(k)}>{v.label}</button>
        ))}
      </div>

      <div className="filters">
        <div className="search">
          <Search size={16} />
          <input placeholder="Search serial, brand, model, employee…" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        <CompanySelect value={company} onChange={setCompany} allLabel="DSV (all)" />
        <CategorySelect value={f.category} onChange={(v) => setF({ ...f, category: v })} />
        <LocationSelect value={f.location} onChange={(v) => setF({ ...f, location: v })} />
        <StatusSelect value={f.status} onChange={setStatus} />
      </div>

      {selected.size > 0 && (
        <div className="bulk-bar">
          <b>{selected.size} selected</b>
          {selected.size < total && (
            <button className="btn btn-xs btn-ghost" disabled={selectingAll} onClick={selectAllMatching}>
              {selectingAll ? 'Selecting…' : `Select all ${total.toLocaleString()} matching`}
            </button>
          )}
          <span className="spacer" />
          <button className="btn btn-xs" onClick={() => setBulk('edit')}><Pencil size={14} /> Edit selected</button>
          <button className="btn btn-xs btn-danger" onClick={() => setBulk('delete')}><Trash2 size={14} /> Delete</button>
          <button className="icon-btn" title="Clear selection" aria-label="Clear selection" onClick={() => setSelected(new Map())}><X size={16} /></button>
        </div>
      )}

      <div className="card flush">
        <DataTable columns={columns} rows={data?.rows} loading={loading} onRowClick={(r) => navigate(`/assets/${r.id}`)} />
        <div className="pager">
          <span className="muted small">Page {page + 1} of {pages}</span>
          <button className="btn btn-xs" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <button className="btn btn-xs" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      </div>

      {adding && <AssetFormModal onClose={() => setAdding(false)} onDone={reload} defaultCompany={company} />}
      <AssetActionModal action={action} onClose={() => setAction(null)} onDone={reload} />
      {bulk === 'edit' && <BulkEditModal assets={[...selected.values()]} onClose={() => setBulk(null)} onDone={afterBulk} />}
      {bulk === 'delete' && <DeleteAssetsModal assets={[...selected.values()]} onClose={() => setBulk(null)} onDone={afterBulk} />}
    </div>
  );
}

const exportCols = [
  { key: 'asset_tag', label: 'Asset ID' },
  { key: 'company_code', label: 'Company' },
  { key: 'category_name', label: 'Category' },
  { key: 'brand', label: 'Brand' },
  { key: 'model', label: 'Model' },
  { key: 'serial_number', label: 'Serial No.' },
  { key: 'status', label: 'Status', get: (r) => STATUSES[r.status]?.label },
  { key: 'employee_name', label: 'Employee' },
  { key: 'employee_email', label: 'Employee email' },
  { key: 'assigned_at', label: 'Assigned', get: (r) => fmtDate(r.assigned_at) },
  { key: 'location_name', label: 'Location' },
  { key: 'purchase_date', label: 'Purchase date' },
  { key: 'purchase_cost', label: 'Cost' },
  { key: 'supplier', label: 'Supplier' },
  { key: 'warranty_end', label: 'Warranty end' },
  { key: 'notes', label: 'Notes' },
];
