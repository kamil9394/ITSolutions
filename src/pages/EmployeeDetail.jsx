import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Download } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import DataTable from '../components/DataTable';
import Badge from '../components/Badge';
import { AssetActionModal } from '../components/AssetModals';
import { EmployeeModal } from './Employees';
import { useAuth } from '../context/AuthContext';
import { useAsync } from '../hooks/useAsync';
import { useRealtime } from '../hooks/useRealtime';
import { supabase } from '../lib/supabase';
import { unwrap } from '../lib/data';
import { REPORTS } from '../lib/reports';
import { exportPDF } from '../lib/export';
import { useLookups } from '../context/LookupsContext';
import { useToast } from '../context/ToastContext';
import { fmtDate, fmtDateTime } from '../lib/format';

export default function EmployeeDetail() {
  const { id } = useParams();
  const { isAdmin } = useAuth();
  const lookups = useLookups();
  const navigate = useNavigate();
  const [action, setAction] = useState(null);
  const [editing, setEditing] = useState(false);
  const toast = useToast();

  const { data, loading, error, reload } = useAsync(async () => {
    const emp = await unwrap(supabase.from('employees').select('*').eq('id', id).single());
    const [assets, history] = await Promise.all([
      unwrap(supabase.from('v_assets').select('*').eq('employee_id', id).order('assigned_at', { ascending: false })),
      unwrap(supabase.from('v_movements').select('*').eq('employee_id', id).order('created_at', { ascending: false }).limit(200)),
    ]);
    return { emp, assets, history };
  }, [id]);
  useRealtime(['assets', 'asset_movements'], () => reload(true));

  if (error) return <div className="page"><div className="callout error">{error.message}</div></div>;
  if (loading && !data) return <div className="page"><p className="muted">Loading…</p></div>;
  const { emp, assets, history } = data;

  const deleteEmployee = async () => {
    if (assets.length) return toast.error(`Return the ${assets.length} asset(s) ${emp.email} holds before deleting them`);
    if (!window.confirm(`Delete ${emp.email}? Their past history entries stay, without the employee link.`)) return;
    try {
      await unwrap(supabase.from('employees').delete().eq('id', emp.id));
      toast.success('Employee deleted');
      navigate('/employees');
    } catch (e) {
      toast.error(e.code === '23503' ? 'This employee still holds assets. Return them first.' : e);
    }
  };

  const printReport = async () => {
    const report = REPORTS.find((r) => r.id === 'employee');
    const sections = await report.load({ employee: emp.email }, lookups);
    exportPDF(`Employee assets - ${emp.full_name || emp.email}`, sections, { filters: { Employee: emp.email } });
  };

  return (
    <div className="page">
      <Link to="/employees" className="back"><ArrowLeft size={16} /> Employees</Link>
      <PageHeader title={emp.full_name || emp.email} subtitle={[emp.email, emp.department, emp.company_code].filter(Boolean).join(' · ')}>
        <button className="btn btn-ghost" onClick={printReport}><Download size={16} /> PDF</button>
        {isAdmin && <button className="btn btn-ghost" onClick={() => setEditing(true)}>Edit</button>}
        {isAdmin && <button className="btn btn-ghost danger-text" onClick={deleteEmployee}>Delete</button>}
      </PageHeader>

      <div className="card flush">
        <div className="card-head pad"><h3>Current assets ({assets.length})</h3></div>
        <DataTable
          rows={assets}
          empty="No assets currently assigned"
          onRowClick={(r) => navigate(`/assets/${r.id}`)}
          columns={[
            { key: 'asset_tag', label: 'Asset ID', render: (r) => <b>{r.asset_tag}</b> },
            { key: 'company_code', label: 'Co.' },
            { key: 'category_name', label: 'Category' },
            { key: 'model', label: 'Brand / Model', get: (r) => [r.brand, r.model].filter(Boolean).join(' ') },
            { key: 'serial_number', label: 'Serial' },
            { key: 'assigned_at', label: 'Assigned', get: (r) => fmtDate(r.assigned_at) },
            ...(isAdmin ? [{
              key: '_a', label: '', sortable: false,
              render: (r) => <button className="btn btn-xs" onClick={(e) => { e.stopPropagation(); setAction({ type: 'return', asset: r }); }}>Return</button>,
            }] : []),
          ]}
        />
      </div>

      <div className="card flush">
        <div className="card-head pad"><h3>History</h3></div>
        <DataTable
          dense
          rows={history}
          empty="No history"
          onRowClick={(r) => navigate(`/assets/${r.asset_id}`)}
          columns={[
            { key: 'created_at', label: 'Date', get: (r) => fmtDateTime(r.created_at) },
            { key: 'movement_type', label: 'Action', render: (r) => <Badge kind="movement" value={r.movement_type} /> },
            { key: 'asset_tag', label: 'Asset ID' },
            { key: 'category_name', label: 'Category' },
            { key: 'to_status', label: 'Result', render: (r) => r.to_status && <Badge value={r.to_status} /> },
            { key: 'notes', label: 'Notes' },
          ]}
        />
      </div>

      <AssetActionModal action={action} onClose={() => setAction(null)} onDone={reload} />
      {editing && <EmployeeModal employee={emp} onClose={() => setEditing(false)} onDone={reload} />}
    </div>
  );
}
