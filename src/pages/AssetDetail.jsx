import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { PageHeader } from '../components/Layout';
import Badge from '../components/Badge';
import { AssetActionModal, assetActions } from '../components/AssetModals';
import { useAuth } from '../context/AuthContext';
import { useAsync } from '../hooks/useAsync';
import { useRealtime } from '../hooks/useRealtime';
import { supabase } from '../lib/supabase';
import { unwrap } from '../lib/data';
import { STATUSES } from '../lib/constants';
import { fmtDate, fmtDateTime, fmtMoney } from '../lib/format';

export default function AssetDetail() {
  const { id } = useParams();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const [action, setAction] = useState(null);

  const { data, loading, error, reload } = useAsync(async () => {
    const [asset, history] = await Promise.all([
      unwrap(supabase.from('v_assets').select('*').eq('id', id).single()),
      unwrap(supabase.from('v_movements').select('*').eq('asset_id', id).order('created_at', { ascending: false })),
    ]);
    return { asset, history };
  }, [id]);

  useRealtime(['assets', 'asset_movements'], () => reload(true));

  if (error) return <div className="page"><div className="callout error">{error.message}</div></div>;
  if (loading && !data) return <div className="page"><p className="muted">Loading…</p></div>;
  const { asset: a, history } = data;

  const info = [
    ['Company', a.company_name],
    ['Category', a.category_name],
    ['Brand', a.brand],
    ['Model', a.model],
    ['Serial number', a.serial_number || (a.requires_serial ? 'Missing' : 'Not applicable')],
    ['Location', a.location_name],
    ['Purchase date', fmtDate(a.purchase_date)],
    ['Purchase cost', fmtMoney(a.purchase_cost)],
    ['Supplier', a.supplier],
    ['Warranty end', fmtDate(a.warranty_end)],
    ['Received', fmtDateTime(a.created_at)],
    ['Status since', fmtDateTime(a.status_changed_at)],
  ];

  return (
    <div className="page">
      <Link to="/assets" className="back"><ArrowLeft size={16} /> Assets</Link>
      <PageHeader title={a.asset_tag} subtitle={[a.category_name, a.brand, a.model].filter(Boolean).join(' · ')}>
        {isAdmin && assetActions(a).map((x) => (
          <button key={x.type} className={`btn ${x.type === 'assign' ? 'btn-primary' : x.type === 'delete' ? 'btn-ghost danger-text' : 'btn-ghost'}`} onClick={() => setAction({ type: x.type, asset: a })}>
            {x.label}
          </button>
        ))}
      </PageHeader>

      <div className="grid-detail">
        <div className="card">
          <div className="status-line">
            <Badge value={a.status} />
            {a.status === 'assigned' && (
              <span>
                to <Link to={`/employees/${a.employee_id}`}><b>{a.employee_name || a.employee_email}</b></Link>
                <span className="muted"> · {a.employee_email} · since {fmtDate(a.assigned_at)}</span>
              </span>
            )}
          </div>
          <dl className="info">
            {info.map(([k, v]) => (
              <div key={k}><dt>{k}</dt><dd>{v || <span className="muted">—</span>}</dd></div>
            ))}
          </dl>
          {a.notes && <p className="notes">{a.notes}</p>}
        </div>

        <div className="card">
          <h3>History</h3>
          <ol className="timeline">
            {history.map((m) => (
              <li key={m.id}>
                <div className="tl-head">
                  <Badge kind="movement" value={m.movement_type} />
                  <span className="muted small">{fmtDateTime(m.created_at)}</span>
                </div>
                <div className="tl-body">
                  {m.from_status && m.to_status && m.from_status !== m.to_status && (
                    <div>{STATUSES[m.from_status]?.label} → <b>{STATUSES[m.to_status]?.label}</b></div>
                  )}
                  {m.employee_email && <div>Employee: {m.employee_name ? `${m.employee_name} (${m.employee_email})` : m.employee_email}</div>}
                  {m.from_company && m.to_company && m.from_company !== m.to_company && <div>Company: {m.from_company} → <b>{m.to_company}</b></div>}
                  {m.from_location_name !== m.to_location_name && (m.from_location_name || m.to_location_name) && (
                    <div>Location: {m.from_location_name || '—'} → {m.to_location_name || '—'}</div>
                  )}
                  {m.notes && <div className="muted">{m.notes}</div>}
                  {m.performed_by_email && <div className="muted small">by {m.performed_by_email}</div>}
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <AssetActionModal action={action} onClose={() => setAction(null)} onDone={() => (action?.type === 'delete' ? navigate('/assets') : reload())} />
    </div>
  );
}
