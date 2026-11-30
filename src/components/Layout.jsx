import { Suspense, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  LayoutDashboard, Package, UserPlus, Upload, Users, ClipboardCheck, FileBarChart, History, Settings, LogOut, Menu, Boxes,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCompany } from '../context/CompanyContext';
import { useLookups } from '../context/LookupsContext';

const NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/assets', label: 'Assets', icon: Package },
  { to: '/assign', label: 'Assign asset', icon: UserPlus, admin: true },
  { to: '/import', label: 'Bulk upload', icon: Upload, admin: true },
  { to: '/employees', label: 'Employees', icon: Users },
  { to: '/audits', label: 'Audits', icon: ClipboardCheck },
  { to: '/reports', label: 'Reports', icon: FileBarChart },
  { to: '/history', label: 'History', icon: History },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export default function Layout() {
  const { profile, isAdmin, signOut } = useAuth();
  const [company, setCompany] = useCompany();
  const { companies } = useLookups();
  const [open, setOpen] = useState(false);

  return (
    <div className={`shell ${open ? 'nav-open' : ''}`}>
      <aside className="sidebar">
        <div className="brand"><Boxes size={22} /> <span>Asset Manager</span></div>
        <div className="company-switch" role="group" aria-label="Company scope">
          <button className={!company ? 'on' : ''} onClick={() => setCompany('')}>DSV</button>
          {['AS', 'CL'].filter((code) => companies.some((c) => c.code === code)).map((code) => (
            <button key={code} className={company === code ? 'on' : ''} onClick={() => setCompany(code)}>{code}</button>
          ))}
        </div>
        <nav onClick={() => setOpen(false)}>
          {NAV.filter((n) => !n.admin || isAdmin).map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
              <Icon size={18} /> {label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="me">
            <div className="me-name">{profile?.full_name || profile?.email}</div>
            <div className="me-role">{profile?.role === 'admin' ? 'Administrator' : 'Viewer (read-only)'}</div>
          </div>
          <button className="icon-btn light" onClick={signOut} title="Sign out" aria-label="Sign out"><LogOut size={18} /></button>
        </div>
      </aside>
      <div className="scrim" onClick={() => setOpen(false)} />
      <main className="main">
        <div className="mobile-bar">
          <button className="icon-btn" onClick={() => setOpen(true)} aria-label="Menu"><Menu size={20} /></button>
          <span className="brand-sm">Asset Manager</span>
          <span className="pill">{company || 'DSV'}</span>
        </div>
        <Suspense fallback={<div className="page muted">Loading…</div>}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}

export function PageHeader({ title, subtitle, children }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      <div className="page-actions">{children}</div>
    </div>
  );
}
