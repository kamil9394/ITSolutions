import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import DataTable from '../components/DataTable';
import Modal from '../components/Modal';
import { CompanySelect, Field } from '../components/Selects';
import { useAuth } from '../context/AuthContext';
import { useCompany } from '../context/CompanyContext';
import { useToast } from '../context/ToastContext';
import { useAsync } from '../hooks/useAsync';
import { useRealtime } from '../hooks/useRealtime';
import { supabase } from '../lib/supabase';
import { fetchAll, unwrap } from '../lib/data';
import { fmtDate } from '../lib/format';

export default function Employees() {
  const { isAdmin } = useAuth();
  const [company] = useCompany();
  const navigate = useNavigate();
  const [term, setTerm] = useState('');
  const [onlyHolding, setOnlyHolding] = useState(true);
  const [adding, setAdding] = useState(false);

  const { data, loading, reload } = useAsync(() => fetchAll(() => supabase.from('v_employees').select('*').order('email')), []);
  useRealtime(['assets'], () => reload(true));

  const rows = useMemo(() => {
    const t = term.trim().toLowerCase();
    return (data || [])
      .filter((e) => !company || e.company_code === company || e.assigned_count > 0)
      .filter((e) => !onlyHolding || e.assigned_count > 0)
      .filter((e) => !t || [e.email, e.full_name, e.department].some((v) => v?.toLowerCase().includes(t)));
  }, [data, term, onlyHolding, company]);

  return (
    <div className="page">
      <PageHeader title="Employees" subtitle="Employees are created automatically the first time an asset is assigned to their email">
        {isAdmin && <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={16} /> Add employee</button>}
      </PageHeader>
      <div className="filters">
        <div className="search"><Search size={16} /><input placeholder="Search name, email, department…" value={term} onChange={(e) => setTerm(e.target.value)} /></div>
        <label className="check"><input type="checkbox" checked={onlyHolding} onChange={(e) => setOnlyHolding(e.target.checked)} /> Only employees holding assets</label>
      </div>
      <div className="card flush">
        <DataTable
          loading={loading}
          rows={rows}
          onRowClick={(r) => navigate(`/employees/${r.id}`)}
          columns={[
            { key: 'full_name', label: 'Name', render: (r) => <b>{r.full_name || '—'}</b> },
            { key: 'email', label: 'Email' },
            { key: 'department', label: 'Department' },
            { key: 'company_code', label: 'Company' },
            { key: 'assigned_count', label: 'Assets held', align: 'right' },
            { key: 'last_activity', label: 'Last activity', get: (r) => fmtDate(r.last_activity) },
          ]}
        />
      </div>
      {adding && <EmployeeModal onClose={() => setAdding(false)} onDone={reload} />}
    </div>
  );
}

export function EmployeeModal({ employee, onClose, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({
    email: employee?.email || '', full_name: employee?.full_name || '', department: employee?.department || '', company_code: employee?.company_code || '',
  });
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const payload = { ...f, email: f.email.trim().toLowerCase(), company_code: f.company_code || null };
      if (employee) await unwrap(supabase.from('employees').update(payload).eq('id', employee.id));
      else await unwrap(supabase.from('employees').insert(payload));
      toast.success('Employee saved');
      onDone?.();
      onClose();
    } catch (err) {
      toast.error(err.code === '23505' ? 'An employee with this email already exists' : err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={employee ? 'Edit employee' : 'Add employee'} onClose={onClose}
      footer={<><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button form="emp-form" className="btn btn-primary" disabled={busy}>Save</button></>}>
      <form id="emp-form" className="grid-form one" onSubmit={submit}>
        <Field label="Email *"><input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Full name"><input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
        <Field label="Department"><input value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} /></Field>
        <Field label="Company"><CompanySelect value={f.company_code} onChange={(v) => setF({ ...f, company_code: v })} allLabel="—" /></Field>
      </form>
    </Modal>
  );
}
