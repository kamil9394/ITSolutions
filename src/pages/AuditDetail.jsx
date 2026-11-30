import { useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ScanLine, Download } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import DataTable from '../components/DataTable';
import Badge from '../components/Badge';
import Modal from '../components/Modal';
import { LocationSelect } from '../components/Selects';
import { Progress } from './Audits';
import { useAuth } from '../context/AuthContext';
import { useLookups } from '../context/LookupsContext';
import { useToast } from '../context/ToastContext';
import { useAsync } from '../hooks/useAsync';
import { useRealtime } from '../hooks/useRealtime';
import { supabase } from '../lib/supabase';
import { fetchAll, rpc, unwrap } from '../lib/data';
import { REPORTS } from '../lib/reports';
import { exportPDF, exportXLSX } from '../lib/export';
import { AUDIT_RESULTS } from '../lib/constants';
import { errMsg, fmtDateTime } from '../lib/format';

export default function AuditDetail() {
  const { id } = useParams();
  const { isAdmin } = useAuth();
  const lookups = useLookups();
  const toast = useToast();
  const [tab, setTab] = useState('pending');
  const [code, setCode] = useState('');
  const [result, setResult] = useState('verified');
  const [foundLoc, setFoundLoc] = useState('');
  const [log, setLog] = useState([]);
  const [completing, setCompleting] = useState(false);
  const inputRef = useRef(null);

  const { data, loading, error, reload } = useAsync(async () => {
    const [audit, items] = await Promise.all([
      unwrap(supabase.from('v_audits').select('*').eq('id', id).single()),
      fetchAll(() => supabase.from('v_audit_items').select('*').eq('audit_id', id).order('asset_tag')),
    ]);
    return { audit, items };
  }, [id]);
  useRealtime(['audit_items', 'audits'], () => reload(true), 300);

  const counts = useMemo(() => {
    const c = {};
    (data?.items || []).forEach((i) => (c[i.result] = (c[i.result] || 0) + 1));
    return c;
  }, [data]);

  if (error) return <div className="page"><div className="callout error">{error.message}</div></div>;
  if (loading && !data) return <div className="page"><p className="muted">Loading…</p></div>;
  const { audit, items } = data;
  const open = audit.status === 'in_progress' && isAdmin;

  const check = async (value, res = result) => {
    const v = value.trim();
    if (!v) return;
    try {
      const r = await rpc('record_audit_check', { p_audit_id: id, p_code: v, p_result: res, p_found_location_id: foundLoc || null, p_notes: null });
      setLog((l) => [{ ok: true, text: `${r.asset_tag} — ${AUDIT_RESULTS[r.result].label}`, tone: AUDIT_RESULTS[r.result].tone }, ...l].slice(0, 8));
      reload(true);
    } catch (e) {
      setLog((l) => [{ ok: false, text: `${v} — ${errMsg(e)}`, tone: 'red' }, ...l].slice(0, 8));
    }
  };

  const onScan = async (e) => {
    e.preventDefault();
    const v = code;
    setCode('');
    await check(v);
    inputRef.current?.focus();
  };

  const exportIt = async (kind) => {
    const sections = await REPORTS.find((r) => r.id === 'audit').load({ audit: id, auditResult: 'all' }, lookups);
    (kind === 'pdf' ? exportPDF : exportXLSX)(`Audit - ${audit.name}`, sections, { filters: { Audit: audit.name } });
  };

  const cancel = async () => {
    if (!window.confirm('Cancel this audit? Results will be kept but no changes are applied.')) return;
    try {
      await unwrap(supabase.from('audits').update({ status: 'cancelled', completed_at: new Date().toISOString() }).eq('id', id));
      reload();
    } catch (e) {
      toast.error(e);
    }
  };

  const shown = tab === 'all' ? items : items.filter((i) => i.result === tab);

  return (
    <div className="page">
      <Link to="/audits" className="back"><ArrowLeft size={16} /> Audits</Link>
      <PageHeader title={audit.name}
        subtitle={`${[audit.company_code || 'DSV (AS + CL)', audit.location_name, audit.category_name].filter(Boolean).join(' · ')} · started ${fmtDateTime(audit.started_at)}`}>
        <Badge kind="audit" value={audit.status} />
        <button className="btn btn-ghost" onClick={() => exportIt('xlsx')}><Download size={16} /> Excel</button>
        <button className="btn btn-ghost" onClick={() => exportIt('pdf')}><Download size={16} /> PDF</button>
        {open && <button className="btn btn-ghost" onClick={cancel}>Cancel audit</button>}
        {open && <button className="btn btn-primary" onClick={() => setCompleting(true)}>Complete audit</button>}
      </PageHeader>

      <div className="card">
        <Progress done={audit.total_items - audit.pending_items} total={audit.total_items} />
        <div className="audit-counts">
          {Object.entries(AUDIT_RESULTS).map(([k, v]) => (
            <div key={k}><b>{counts[k] || 0}</b><Badge kind="result" value={k}>{v.label}</Badge></div>
          ))}
        </div>
      </div>

      {open && (
        <div className="card">
          <h3><ScanLine size={16} /> Scan or type asset ID / serial number</h3>
          <form className="scan-form" onSubmit={onScan}>
            <input ref={inputRef} autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. AS-LAP-00012 or serial — press Enter" />
            <select value={result} onChange={(e) => setResult(e.target.value)}>
              <option value="verified">Found — OK</option>
              <option value="damaged">Found — damaged</option>
              <option value="missing">Missing</option>
            </select>
            <LocationSelect value={foundLoc} onChange={setFoundLoc} allLabel="Found location (optional)" />
            <button className="btn btn-primary">Record</button>
          </form>
          {log.length > 0 && (
            <ul className="scan-log">{log.map((l, i) => <li key={i} className={`tone-${l.tone}`}>{l.text}</li>)}</ul>
          )}
        </div>
      )}

      <div className="status-tabs">
        {['pending', 'verified', 'missing', 'damaged', 'wrong_location', 'unexpected', 'all'].map((k) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {k === 'all' ? 'All' : AUDIT_RESULTS[k].label} <span className="count">{k === 'all' ? items.length : counts[k] || 0}</span>
          </button>
        ))}
      </div>
      <div className="card flush">
        <DataTable
          dense
          rows={shown}
          maxRows={1000}
          empty="Nothing here"
          columns={[
            { key: 'asset_tag', label: 'Asset ID', render: (r) => <Link to={`/assets/${r.asset_id}`}><b>{r.asset_tag}</b></Link> },
            { key: 'category_name', label: 'Category' },
            { key: 'serial_number', label: 'Serial' },
            { key: 'expected_location_name', label: 'Expected location' },
            { key: 'expected_employee_email', label: 'Expected holder' },
            { key: 'result', label: 'Result', render: (r) => <Badge kind="result" value={r.result} /> },
            { key: 'found_location_name', label: 'Found at' },
            { key: 'checked_at', label: 'Checked', get: (r) => fmtDateTime(r.checked_at) },
            ...(open ? [{
              key: '_a', label: '', sortable: false,
              render: (r) => (
                <div className="row-actions">
                  <button className="btn btn-xs" onClick={() => check(r.asset_tag, 'verified')}>OK</button>
                  <button className="btn btn-xs" onClick={() => check(r.asset_tag, 'damaged')}>Damaged</button>
                  <button className="btn btn-xs" onClick={() => check(r.asset_tag, 'missing')}>Missing</button>
                </div>
              ),
            }] : []),
          ]}
        />
      </div>

      {completing && <CompleteModal audit={audit} onClose={() => setCompleting(false)} onDone={() => { reload(); setTab('all'); }} />}
    </div>
  );
}

function CompleteModal({ audit, onClose, onDone }) {
  const toast = useToast();
  const [reconcile, setReconcile] = useState(true);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await rpc('complete_audit', { p_audit_id: audit.id, p_reconcile: reconcile });
      toast.success('Audit completed');
      onDone();
      onClose();
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  return (
    <Modal title="Complete audit" onClose={onClose}
      footer={<><button className="btn btn-ghost" onClick={onClose}>Back</button><button className="btn btn-primary" onClick={go} disabled={busy}>Complete audit</button></>}>
      <p><b>{audit.pending_items}</b> item(s) not yet checked will be recorded as <b>missing</b>.</p>
      <label className="check">
        <input type="checkbox" checked={reconcile} onChange={(e) => setReconcile(e.target.checked)} />
        Reconcile stock: mark missing assets as lost, damaged ones as damaged, and update locations of misplaced assets
      </label>
      <p className="muted small">Every result is written to each asset’s history either way.</p>
    </Modal>
  );
}
