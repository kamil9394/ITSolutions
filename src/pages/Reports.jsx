import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FileSpreadsheet, FileText, FileDown, RefreshCw, Radio } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import DataTable from '../components/DataTable';
import { CompanySelect, CategorySelect, LocationSelect, StatusSelect, Field } from '../components/Selects';
import { EmployeeEmailList } from '../components/AssetModals';
import { useCompany } from '../context/CompanyContext';
import { useLookups } from '../context/LookupsContext';
import { useToast } from '../context/ToastContext';
import { useRealtime } from '../hooks/useRealtime';
import { supabase } from '../lib/supabase';
import { REPORTS } from '../lib/reports';
import { exportCSV, exportPDF, exportXLSX } from '../lib/export';
import { MOVEMENTS, AUDIT_RESULTS, STATUSES } from '../lib/constants';
import { fmtDateTime } from '../lib/format';

const EMPTY = { company: '', category: '', location: '', employee: '', from: '', to: '', movementType: '', auditResult: '', audit: '', statusDL: '' };

export default function Reports() {
  const [params, setParams] = useSearchParams();
  const [globalCompany] = useCompany();
  const lookups = useLookups();
  const toast = useToast();
  const reportId = params.get('r') || 'available';
  const report = REPORTS.find((r) => r.id === reportId) || REPORTS[0];
  const [f, setF] = useState({ ...EMPTY, company: globalCompany });
  const [state, setState] = useState({ sections: null, loading: false, error: null, at: null });
  const [audits, setAudits] = useState([]);
  const [tick, setTick] = useState(0);

  useEffect(() => setF((x) => ({ ...x, company: globalCompany })), [globalCompany]);
  useEffect(() => {
    supabase.from('audits').select('id, name, started_at').order('started_at', { ascending: false }).limit(200).then(({ data }) => setAudits(data || []));
  }, []);

  const key = JSON.stringify([report.id, f, lookups.ready, tick]);
  useEffect(() => {
    if (!lookups.ready) return;
    let active = true;
    const t = setTimeout(async () => {
      setState((s) => ({ ...s, loading: true, error: null }));
      try {
        const sections = await report.load(f, lookups);
        if (active) setState({ sections, loading: false, error: null, at: new Date() });
      } catch (error) {
        if (active) setState((s) => ({ ...s, loading: false, error }));
      }
    }, 250);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Real-time: re-run when stock moves
  useRealtime(['assets', 'asset_movements', 'audit_items'], () => setTick((n) => n + 1), 1200);

  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v?.target ? v.target.value : v }));
  const has = (k) => report.filters.includes(k);

  const filterLabels = useMemo(() => {
    const cat = lookups.categories.find((c) => c.id === f.category)?.name;
    const loc = lookups.locations.find((l) => l.id === f.location)?.name;
    return {
      Company: has('company') ? f.company || 'All' : '',
      Category: has('category') ? cat : '',
      Location: has('location') ? loc : '',
      Employee: has('employee') ? f.employee : '',
      From: has('from') ? f.from : '',
      To: has('to') ? f.to : '',
      'Movement type': has('movementType') && f.movementType ? MOVEMENTS[f.movementType].label : '',
      Status: has('statusDL') && f.statusDL ? STATUSES[f.statusDL].label : '',
      Audit: has('audit') ? audits.find((a) => a.id === f.audit)?.name : '',
    };
  }, [f, report, lookups, audits]); // eslint-disable-line react-hooks/exhaustive-deps

  const doExport = (fn) => {
    if (!state.sections) return;
    try {
      fn(`${report.label} Report`, state.sections, { filters: filterLabels });
    } catch (e) {
      toast.error(e);
    }
  };

  const rowsCount = state.sections?.reduce((s, x) => s + x.rows.filter((r) => !r._total).length, 0) ?? 0;

  return (
    <div className="page">
      <PageHeader title="Reports" subtitle="Live reports — they refresh automatically when stock changes">
        <button className="btn btn-ghost" disabled={!state.sections} onClick={() => doExport(exportXLSX)}><FileSpreadsheet size={16} /> Excel</button>
        <button className="btn btn-ghost" disabled={!state.sections} onClick={() => doExport(exportCSV)}><FileText size={16} /> CSV</button>
        <button className="btn btn-ghost" disabled={!state.sections} onClick={() => doExport(exportPDF)}><FileDown size={16} /> PDF</button>
      </PageHeader>

      <div className="report-tabs">
        {REPORTS.map((r) => (
          <button key={r.id} className={r.id === report.id ? 'on' : ''} onClick={() => setParams({ r: r.id })}>
            <b>{r.label}</b>
            <span>{r.description}</span>
          </button>
        ))}
      </div>

      <div className="card">
        <div className="report-filters">
          {has('audit') && (
            <Field label="Audit">
              <select value={f.audit} onChange={set('audit')}>
                <option value="">All audits</option>
                {audits.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
          )}
          {has('company') && <Field label="Company"><CompanySelect value={f.company} onChange={set('company')} /></Field>}
          {has('category') && <Field label="Category"><CategorySelect value={f.category} onChange={set('category')} /></Field>}
          {has('statusDL') && <Field label="Status"><StatusSelect only={['damaged', 'in_repair', 'lost']} allLabel="Damaged, repair & lost" value={f.statusDL} onChange={set('statusDL')} /></Field>}
          {has('movementType') && (
            <Field label="Movement type">
              <select value={f.movementType} onChange={set('movementType')}>
                <option value="">All types</option>
                {Object.entries(MOVEMENTS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </Field>
          )}
          {has('auditResult') && (
            <Field label="Result">
              <select value={f.auditResult} onChange={set('auditResult')}>
                <option value="">Discrepancies only</option>
                <option value="all">All results</option>
                {Object.entries(AUDIT_RESULTS).filter(([k]) => k !== 'verified').map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                <option value="verified">Verified</option>
              </select>
            </Field>
          )}
          {has('employee') && (
            <Field label="Employee email">
              <input list="employee-emails" value={f.employee} onChange={set('employee')} placeholder={report.id === 'employee' ? 'Pick an employee (or leave blank)' : 'Any'} />
              <EmployeeEmailList />
            </Field>
          )}
          {has('location') && <Field label="Location"><LocationSelect value={f.location} onChange={set('location')} /></Field>}
          {has('from') && <Field label={`From${report.dateHint ? ` (${report.dateHint.toLowerCase()})` : ''}`}><input type="date" value={f.from} onChange={set('from')} /></Field>}
          {has('to') && <Field label="To"><input type="date" value={f.to} onChange={set('to')} /></Field>}
          <div className="report-filter-actions">
            <button className="btn btn-xs btn-ghost" onClick={() => setF({ ...EMPTY })}>Reset</button>
            <button className="btn btn-xs" onClick={() => setTick((n) => n + 1)}><RefreshCw size={12} /> Refresh</button>
          </div>
        </div>
        <div className="report-meta small muted">
          <Radio size={12} className="live" /> {state.loading ? 'Updating…' : state.at ? `Updated ${fmtDateTime(state.at)} · ${rowsCount.toLocaleString()} rows` : ''}
        </div>
      </div>

      {state.error && <div className="callout error">{state.error.message}</div>}

      {state.sections?.map((s, i) => (
        <div key={`${report.id}-${i}`} className="card flush">
          <div className="card-head pad">
            <h3>{s.title}</h3>
            <span className="muted small">{s.rows.filter((r) => !r._total).length} rows</span>
          </div>
          <DataTable dense rows={s.rows} columns={s.columns} maxRows={300} empty="No matching records" rowKey="__none" />
        </div>
      ))}
    </div>
  );
}
