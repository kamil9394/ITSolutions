import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../components/Layout';
import DataTable from '../components/DataTable';
import Badge from '../components/Badge';
import { CompanySelect, CategorySelect } from '../components/Selects';
import { useCompany } from '../context/CompanyContext';
import { useAsync } from '../hooks/useAsync';
import { useRealtime } from '../hooks/useRealtime';
import { supabase } from '../lib/supabase';
import { applyMovementFilters } from '../lib/data';
import { MOVEMENTS, STATUSES } from '../lib/constants';
import { fmtDateTime } from '../lib/format';

const PAGE = 50;

export default function History() {
  const [company, setCompany] = useCompany();
  const navigate = useNavigate();
  const [f, setF] = useState({ category: '', movementType: '', employee: '', from: '', to: '' });
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [company, f]);

  const { data, loading, reload } = useAsync(async () => {
    const { data: rows, count, error } = await applyMovementFilters(supabase.from('v_movements').select('*', { count: 'exact' }), { ...f, company })
      .order('created_at', { ascending: false })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    return { rows, count };
  }, [company, f.category, f.movementType, f.employee, f.from, f.to, page]);
  useRealtime(['asset_movements'], () => reload(true));

  const pages = Math.max(1, Math.ceil((data?.count || 0) / PAGE));
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v?.target ? v.target.value : v }));

  return (
    <div className="page">
      <PageHeader title="History" subtitle="Full audit trail of receipts, assignments, returns, transfers, status changes and audits" />
      <div className="filters">
        <CompanySelect value={company} onChange={setCompany} />
        <CategorySelect value={f.category} onChange={set('category')} />
        <select value={f.movementType} onChange={set('movementType')}>
          <option value="">All activity</option>
          {Object.entries(MOVEMENTS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <input placeholder="Employee email" value={f.employee} onChange={set('employee')} />
        <input type="date" value={f.from} onChange={set('from')} aria-label="From" />
        <input type="date" value={f.to} onChange={set('to')} aria-label="To" />
      </div>
      <div className="card flush">
        <DataTable
          dense
          loading={loading}
          rows={data?.rows}
          onRowClick={(r) => navigate(`/assets/${r.asset_id}`)}
          columns={[
            { key: 'created_at', label: 'When', get: (r) => fmtDateTime(r.created_at) },
            { key: 'movement_type', label: 'Activity', render: (r) => <Badge kind="movement" value={r.movement_type} /> },
            { key: 'asset_tag', label: 'Asset ID', render: (r) => <b>{r.asset_tag}</b> },
            { key: 'category_name', label: 'Category' },
            { key: 'company_code', label: 'Co.', get: (r) => (r.to_company && r.to_company !== r.from_company && r.from_company ? `${r.from_company} → ${r.to_company}` : r.company_code) },
            { key: 'to_status', label: 'Status', get: (r) => (r.from_status && r.from_status !== r.to_status ? `${STATUSES[r.from_status]?.label} → ${STATUSES[r.to_status]?.label}` : STATUSES[r.to_status]?.label) },
            { key: 'employee_email', label: 'Employee' },
            { key: 'notes', label: 'Notes', render: (r) => <span className="ellipsis-cell" title={r.notes}>{r.notes}</span> },
            { key: 'performed_by_email', label: 'By' },
          ]}
        />
        <div className="pager">
          <span className="muted small">{(data?.count || 0).toLocaleString()} events · page {page + 1} of {pages}</span>
          <button className="btn btn-xs" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <button className="btn btn-xs" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      </div>
    </div>
  );
}
