import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Legend, CartesianGrid, PieChart, Pie, Cell, LineChart, Line,
} from 'recharts';
import { AlertTriangle, Package, CheckCircle2, UserCheck, Wrench, SearchX, ClipboardCheck } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import Badge from '../components/Badge';
import { useCompany } from '../context/CompanyContext';
import { useLookups } from '../context/LookupsContext';
import { useAsync } from '../hooks/useAsync';
import { useRealtime } from '../hooks/useRealtime';
import { supabase } from '../lib/supabase';
import { fetchAll, buildStockSummary, unwrap } from '../lib/data';
import { STATUSES, CHART_COLORS } from '../lib/constants';
import { fmtDateTime, isoDay } from '../lib/format';

const DAYS = 30;

export default function Dashboard() {
  const [company] = useCompany();
  const { categories, companies } = useLookups();
  const navigate = useNavigate();

  const { data, loading, error, reload } = useAsync(async () => {
    const since = new Date(Date.now() - DAYS * 864e5).toISOString();
    const scoped = (q) => (company ? q.eq('company_code', company) : q);
    const [assets, movements, recent, audits] = await Promise.all([
      fetchAll(() => scoped(supabase.from('assets').select('id, company_code, category_id, status'))),
      fetchAll(() => {
        let q = supabase.from('v_movements').select('movement_type, created_at, company_code, to_company, from_company, category_id').gte('created_at', since);
        if (company) q = q.or(`company_code.eq.${company},to_company.eq.${company}`);
        return q;
      }),
      unwrap(scoped(supabase.from('v_movements').select('*')).order('created_at', { ascending: false }).limit(8)),
      unwrap(supabase.from('v_audits').select('*').order('started_at', { ascending: false }).limit(5)),
    ]);
    return { assets, movements, recent, audits };
  }, [company]);

  useRealtime(['assets', 'asset_movements', 'audits', 'audit_items'], () => reload(true));

  const stats = useMemo(() => {
    if (!data) return null;
    const by = Object.fromEntries(Object.keys(STATUSES).map((k) => [k, 0]));
    data.assets.forEach((a) => (by[a.status] += 1));
    const active = data.assets.length - by.retired;
    const scopeCos = company ? [company] : companies.map((c) => c.code);
    const summary = buildStockSummary({ assets: data.assets, categories, companies: scopeCos });
    const byCategory = categories.map((c) => {
      const rows = summary.filter((r) => r.category_id === c.id);
      const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
      return { name: c.name, Available: sum('available'), Assigned: sum('assigned'), 'Repair / damaged': sum('in_repair') + sum('damaged'), Lost: sum('lost') };
    });
    const perCompany = scopeCos.map((co) => {
      const own = data.assets.filter((a) => a.company_code === co);
      const c = (s) => own.filter((a) => a.status === s).length;
      return { co, total: own.filter((a) => a.status !== 'retired').length, available: c('available'), assigned: c('assigned'), damaged: c('damaged') + c('in_repair'), lost: c('lost') };
    });
    const lowStock = summary.filter((r) => r.threshold > 0 && r.available < r.threshold);
    // Movement trend
    const days = [];
    for (let i = DAYS - 1; i >= 0; i--) days.push(isoDay(new Date(Date.now() - i * 864e5)));
    const trend = days.map((d) => ({ day: d.slice(5), Received: 0, Assigned: 0, Returned: 0 }));
    const idx = Object.fromEntries(days.map((d, i) => [d, i]));
    data.movements.forEach((m) => {
      const i = idx[isoDay(new Date(m.created_at))];
      if (i == null) return;
      if (m.movement_type === 'received') trend[i].Received += 1;
      if (m.movement_type === 'assigned') trend[i].Assigned += 1;
      if (m.movement_type === 'returned') trend[i].Returned += 1;
    });
    const pie = Object.entries(by).filter(([, v]) => v > 0).map(([k, v]) => ({ key: k, name: STATUSES[k].label, value: v }));
    const openAudits = data.audits.filter((a) => a.status === 'in_progress');
    return { by, active, byCategory, perCompany, lowStock, trend, pie, openAudits };
  }, [data, categories, companies, company]);

  if (error) return <div className="page"><div className="callout error">Could not load dashboard: {error.message}</div></div>;
  if (loading && !data) return <div className="page"><p className="muted">Loading dashboard…</p></div>;

  const { by, active } = stats;
  const pct = (n) => (active ? Math.round((n / active) * 100) : 0);
  const lastAudit = data.audits.find((a) => a.status === 'completed');

  return (
    <div className="page">
      <PageHeader title="Dashboard" subtitle={`${company || 'DSV · all companies'} · live stock overview`} />

      <div className="kpis">
        <Kpi icon={Package} label="Total assets" value={active} sub={`${by.retired} retired`} to="/assets" />
        <Kpi icon={CheckCircle2} label="Available stock" value={by.available} sub={`${pct(by.available)}% of fleet`} tone="green" to="/assets?status=available" />
        <Kpi icon={UserCheck} label="Assigned" value={by.assigned} sub={`${pct(by.assigned)}% utilisation`} tone="blue" to="/assets?status=assigned" />
        <Kpi icon={Wrench} label="Damaged / repair" value={by.damaged + by.in_repair} sub={`${by.in_repair} in repair`} tone="orange" to="/assets?status=damaged" />
        <Kpi icon={SearchX} label="Lost" value={by.lost} tone="red" to="/assets?status=lost" />
        <Kpi icon={ClipboardCheck} label="Open audits" value={stats.openAudits.length}
          sub={lastAudit ? `Last: ${lastAudit.missing_items} missing` : 'No completed audits'} tone="indigo" to="/audits" />
      </div>

      {!company && (
        <div className="grid-2">
          {stats.perCompany.map((c) => (
            <div key={c.co} className="card company-card">
              <div className="company-card-head"><h3>{c.co} stock</h3><span className="muted small">{c.total} assets</span></div>
              <div className="mini-stats">
                <div><b>{c.available}</b><span>Available</span></div>
                <div><b>{c.assigned}</b><span>Assigned</span></div>
                <div><b>{c.damaged}</b><span>Damaged / repair</span></div>
                <div><b>{c.lost}</b><span>Lost</span></div>
              </div>
              <StackBar parts={[['available', c.available], ['assigned', c.assigned], ['damaged', c.damaged], ['lost', c.lost]]} />
            </div>
          ))}
        </div>
      )}

      <div className="grid-dash">
        <div className="card span-2">
          <h3>Stock by category</h3>
          <div className="chart">
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={stats.byCategory} margin={{ top: 8, right: 8, left: -16, bottom: 0 }} barCategoryGap="28%">
                <CartesianGrid vertical={false} stroke="var(--line)" />
                <XAxis dataKey="name" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} interval={0} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                <Tooltip cursor={{ fill: 'rgba(100,116,139,.08)' }} />
                <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="Available" stackId="s" fill={CHART_COLORS.available} stroke="#fff" strokeWidth={2} />
                <Bar dataKey="Assigned" stackId="s" fill={CHART_COLORS.assigned} stroke="#fff" strokeWidth={2} />
                <Bar dataKey="Repair / damaged" stackId="s" fill={CHART_COLORS.damaged} stroke="#fff" strokeWidth={2} />
                <Bar dataKey="Lost" stackId="s" fill={CHART_COLORS.lost} stroke="#fff" strokeWidth={2} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="card">
          <h3>Status breakdown</h3>
          <div className="chart">
            <ResponsiveContainer width="100%" height={220}>
              <PieChart>
                <Pie data={stats.pie} dataKey="value" nameKey="name" innerRadius={55} outerRadius={85} paddingAngle={2} stroke="#fff" strokeWidth={2}>
                  {stats.pie.map((p) => <Cell key={p.key} fill={CHART_COLORS[p.key]} />)}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <ul className="legend-list">
            {stats.pie.map((p) => (
              <li key={p.key}><i style={{ background: CHART_COLORS[p.key] }} />{p.name}<b>{p.value}</b></li>
            ))}
          </ul>
        </div>

        <div className="card span-2">
          <h3>Stock movements — last {DAYS} days</h3>
          <div className="chart">
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={stats.trend} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--line)" />
                <XAxis dataKey="day" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} interval={4} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                <Tooltip />
                <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                <Line type="monotone" dataKey="Received" stroke="#16a34a" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="Assigned" stroke="#2563eb" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="Returned" stroke="#9333ea" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="card">
          <h3><AlertTriangle size={16} className="warn-icon" /> Low stock alerts</h3>
          {!stats.lowStock.length ? (
            <p className="muted small">All categories are above their minimum stock level.</p>
          ) : (
            <ul className="alert-list">
              {stats.lowStock.map((r) => (
                <li key={`${r.company}-${r.category_id}`}>
                  <span><b>{r.company}</b> · {r.category}</span>
                  <span className="badge badge-red">{r.available} / min {r.threshold}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card span-2">
          <div className="card-head"><h3>Recent activity</h3><Link to="/history" className="small">View all</Link></div>
          <ul className="activity">
            {data.recent.map((m) => (
              <li key={m.id} onClick={() => navigate(`/assets/${m.asset_id}`)}>
                <Badge kind="movement" value={m.movement_type} />
                <div className="activity-main">
                  <b>{m.category_name}</b> {(m.brand || m.model) && <span className="muted">{[m.brand, m.model].filter(Boolean).join(' ')}</span>}
                  {m.employee_email && <span> · {m.employee_email}</span>}
                  {m.notes && <div className="muted small ellipsis">{m.notes}</div>}
                </div>
                <span className="muted small nowrap">{fmtDateTime(m.created_at)}</span>
              </li>
            ))}
            {!data.recent.length && <li className="muted">No activity yet.</li>}
          </ul>
        </div>

        <div className="card">
          <div className="card-head"><h3>Audits</h3><Link to="/audits" className="small">Open audits</Link></div>
          <ul className="activity">
            {data.audits.map((a) => (
              <li key={a.id} onClick={() => navigate(`/audits/${a.id}`)}>
                <Badge kind="audit" value={a.status} />
                <div className="activity-main">
                  <b>{a.name}</b>
                  <div className="muted small">
                    {a.verified_items}/{a.total_items} verified · {a.missing_items} missing · {a.pending_items} pending
                  </div>
                </div>
              </li>
            ))}
            {!data.audits.length && <li className="muted">No audits yet.</li>}
          </ul>
        </div>
      </div>
    </div>
  );
}

function Kpi({ icon: Icon, label, value, sub, tone = 'slate', to }) {
  return (
    <Link to={to} className={`kpi kpi-${tone}`}>
      <div className="kpi-icon"><Icon size={18} /></div>
      <div>
        <div className="kpi-label">{label}</div>
        <div className="kpi-value">{value.toLocaleString()}</div>
        {sub && <div className="kpi-sub">{sub}</div>}
      </div>
    </Link>
  );
}

function StackBar({ parts }) {
  const total = parts.reduce((s, [, v]) => s + v, 0) || 1;
  return (
    <div className="stackbar" aria-hidden>
      {parts.filter(([, v]) => v > 0).map(([k, v]) => (
        <span key={k} style={{ width: `${(v / total) * 100}%`, background: CHART_COLORS[k] }} title={`${STATUSES[k].label}: ${v}`} />
      ))}
    </div>
  );
}
