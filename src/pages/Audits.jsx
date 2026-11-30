import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import DataTable from '../components/DataTable';
import Badge from '../components/Badge';
import Modal from '../components/Modal';
import { CompanySelect, CategorySelect, LocationSelect, Field } from '../components/Selects';
import { useAuth } from '../context/AuthContext';
import { useCompany } from '../context/CompanyContext';
import { useToast } from '../context/ToastContext';
import { useAsync } from '../hooks/useAsync';
import { useRealtime } from '../hooks/useRealtime';
import { supabase } from '../lib/supabase';
import { fetchAll, rpc } from '../lib/data';
import { fmtDate } from '../lib/format';

export default function Audits() {
  const { isAdmin } = useAuth();
  const [company] = useCompany();
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  const { data, loading, reload } = useAsync(
    () => fetchAll(() => {
      let q = supabase.from('v_audits').select('*').order('started_at', { ascending: false });
      if (company) q = q.or(`company_code.eq.${company},company_code.is.null`);
      return q;
    }),
    [company],
  );
  useRealtime(['audits', 'audit_items'], () => reload(true));

  return (
    <div className="page">
      <PageHeader title="Audits" subtitle="Count and verify stock, then reconcile missing, damaged and misplaced assets">
        {isAdmin && <button className="btn btn-primary" onClick={() => setStarting(true)}><Plus size={16} /> Start audit</button>}
      </PageHeader>
      <div className="card flush">
        <DataTable
          loading={loading}
          rows={data}
          empty="No audits yet"
          onRowClick={(r) => navigate(`/audits/${r.id}`)}
          columns={[
            { key: 'name', label: 'Audit', render: (r) => <b>{r.name}</b> },
            { key: 'status', label: 'Status', render: (r) => <Badge kind="audit" value={r.status} /> },
            { key: 'scope', label: 'Scope', get: (r) => [r.company_code || 'DSV (AS + CL)', r.location_name, r.category_name].filter(Boolean).join(' · ') },
            { key: 'progress', label: 'Progress', get: (r) => (r.total_items ? (r.total_items - r.pending_items) / r.total_items : 0),
              render: (r) => <Progress done={r.total_items - r.pending_items} total={r.total_items} /> },
            { key: 'verified_items', label: 'Verified', align: 'right' },
            { key: 'missing_items', label: 'Missing', align: 'right', render: (r) => (r.missing_items ? <b className="err-text">{r.missing_items}</b> : 0) },
            { key: 'damaged_items', label: 'Damaged', align: 'right' },
            { key: 'started_at', label: 'Started', get: (r) => fmtDate(r.started_at) },
            { key: 'completed_at', label: 'Completed', get: (r) => fmtDate(r.completed_at) },
          ]}
        />
      </div>
      {starting && <StartAuditModal onClose={() => setStarting(false)} onDone={(id) => navigate(`/audits/${id}`)} />}
    </div>
  );
}

export function Progress({ done, total }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="progress" title={`${done} of ${total}`}>
      <div className="progress-bar"><span style={{ width: `${pct}%` }} /></div>
      <span className="small muted">{pct}%</span>
    </div>
  );
}

function StartAuditModal({ onClose, onDone }) {
  const [company] = useCompany();
  const toast = useToast();
  const [f, setF] = useState({
    name: `Stock audit ${new Date().toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`,
    company, location: '', category: '', includeAssigned: false, notes: '',
  });
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const id = await rpc('start_audit', {
        p_name: f.name, p_company: f.company || null, p_location_id: f.location || null, p_category_id: f.category || null,
        p_include_assigned: f.includeAssigned, p_notes: f.notes || null,
      });
      toast.success('Audit started');
      onDone(id);
    } catch (err) {
      toast.error(err);
      setBusy(false);
    }
  };
  return (
    <Modal title="Start audit" onClose={onClose}
      footer={<><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button form="audit-form" className="btn btn-primary" disabled={busy}>Start</button></>}>
      <form id="audit-form" className="grid-form one" onSubmit={submit}>
        <Field label="Audit name *"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Company"><CompanySelect value={f.company} onChange={(v) => setF({ ...f, company: v })} /></Field>
        <Field label="Location"><LocationSelect value={f.location} onChange={(v) => setF({ ...f, location: v })} /></Field>
        <Field label="Category"><CategorySelect value={f.category} onChange={(v) => setF({ ...f, category: v })} /></Field>
        <label className="check"><input type="checkbox" checked={f.includeAssigned} onChange={(e) => setF({ ...f, includeAssigned: e.target.checked })} /> Include assets assigned to employees</label>
        <Field label="Notes"><textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <p className="muted small">A snapshot of every matching asset (excluding lost and retired) is taken as the expected list.</p>
      </form>
    </Modal>
  );
}
