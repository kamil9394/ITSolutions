import { supabase } from './supabase';
import {
  fetchAll, applyAssetFilters, applyMovementFilters, filterMovementsByLocation, buildStockSummary, totalsRow, nextDay,
} from './data';
import { STATUSES, MOVEMENTS, AUDIT_RESULTS } from './constants';
import { fmtDate, fmtDateTime } from './format';

const st = (s) => STATUSES[s]?.label ?? s ?? '';
const mv = (s) => MOVEMENTS[s]?.label ?? s ?? '';
const ar = (s) => AUDIT_RESULTS[s]?.label ?? s ?? '';

const assetsQ = (f, dateField, order = true) => () => {
  let q = applyAssetFilters(supabase.from('v_assets').select('*'), f, dateField);
  if (order) q = q.order('company_code').order('category_name').order('asset_tag');
  return q;
};

const C = {
  company: { key: 'company_code', label: 'Company' },
  category: { key: 'category_name', label: 'Category' },
  tag: { key: 'asset_tag', label: 'Asset ID' },
  serial: { key: 'serial_number', label: 'Serial No.' },
  brand: { key: 'brand', label: 'Brand' },
  model: { key: 'model', label: 'Model' },
  location: { key: 'location_name', label: 'Location' },
  status: { key: 'status', label: 'Status', get: (r) => st(r.status) },
  empName: { key: 'employee_name', label: 'Employee' },
  empEmail: { key: 'employee_email', label: 'Email' },
};

const stockCols = [
  { key: 'company', label: 'Company' },
  { key: 'category', label: 'Category' },
  { key: 'received', label: 'Received' },
  { key: 'transferred_in', label: 'Transfer in' },
  { key: 'transferred_out', label: 'Transfer out' },
  { key: 'returned', label: 'Returned' },
  { key: 'total', label: 'Total held' },
  { key: 'available', label: 'Available' },
  { key: 'assigned', label: 'Assigned' },
  { key: 'in_repair', label: 'In repair' },
  { key: 'damaged', label: 'Damaged' },
  { key: 'lost', label: 'Lost' },
  { key: 'retired', label: 'Retired' },
];
const stockKeys = stockCols.slice(2).map((c) => c.key);

const scopeCompanies = (f, lookups) => (f.company ? [f.company] : lookups.companies.map((c) => c.code));
const scopeCategories = (f, lookups) => (f.category ? lookups.categories.filter((c) => c.id === f.category) : lookups.categories);

export const REPORTS = [
  {
    id: 'available',
    label: 'Available Stock',
    description: 'Assets currently available for assignment, by company and category',
    filters: ['company', 'category', 'location', 'from', 'to'],
    dateHint: 'Received date',
    async load(f, lookups) {
      const rows = await fetchAll(assetsQ({ ...f, status: 'available', employee: '' }, 'created_at'));
      const summary = buildStockSummary({
        assets: rows, categories: scopeCategories(f, lookups), companies: scopeCompanies(f, lookups),
      }).map((r) => ({ ...r, stock_state: r.threshold && r.available < r.threshold ? 'LOW' : 'OK' }));
      return [
        {
          title: 'Available by company & category', sheet: 'Summary',
          columns: [
            { key: 'company', label: 'Company' }, { key: 'category', label: 'Category' },
            { key: 'available', label: 'Available' }, { key: 'threshold', label: 'Min. stock' }, { key: 'stock_state', label: 'Stock level' },
          ],
          rows: [...summary, totalsRow(summary, ['available'])],
        },
        {
          title: 'Available assets', sheet: 'Assets',
          columns: [C.company, C.category, C.tag, C.brand, C.model, C.serial, C.location, { key: 'created_at', label: 'Received', get: (r) => fmtDate(r.created_at) }],
          rows,
        },
      ];
    },
  },
  {
    id: 'assigned',
    label: 'Assigned Assets',
    description: 'Assets currently assigned to employees',
    filters: ['company', 'category', 'employee', 'location', 'from', 'to'],
    dateHint: 'Assignment date',
    async load(f) {
      const rows = await fetchAll(() =>
        applyAssetFilters(supabase.from('v_assets').select('*'), { ...f, status: 'assigned' }, 'assigned_at')
          .order('employee_email').order('assigned_at', { ascending: false }));
      return [{
        title: 'Assigned assets', sheet: 'Assigned',
        columns: [
          C.empName, C.empEmail, { key: 'employee_department', label: 'Department' }, C.company, C.category, C.tag, C.serial,
          { key: 'model', label: 'Brand / Model', get: (r) => [r.brand, r.model].filter(Boolean).join(' ') },
          { key: 'assigned_at', label: 'Assigned', get: (r) => fmtDate(r.assigned_at) },
        ],
        rows,
      }];
    },
  },
  {
    id: 'stock',
    label: 'Stock Summary',
    description: 'Received, transferred, returned vs. available, assigned, damaged, lost',
    filters: ['company', 'category', 'location', 'from', 'to'],
    dateHint: 'Movement date (received / returned / transferred)',
    async load(f, lookups) {
      const [assets, movements] = await Promise.all([
        fetchAll(assetsQ({ company: f.company, category: f.category, location: f.location }, null, false)),
        fetchAll(() => applyMovementFilters(
          supabase.from('v_movements').select('*').in('movement_type', ['received', 'returned', 'transferred']),
          { company: f.company, category: f.category, from: f.from, to: f.to })),
      ]);
      const rows = buildStockSummary({
        assets, movements: filterMovementsByLocation(movements, f.location),
        categories: scopeCategories(f, lookups), companies: scopeCompanies(f, lookups),
      });
      return [{ title: 'Stock summary', sheet: 'Stock summary', columns: stockCols, rows: [...rows, totalsRow(rows, stockKeys, 'company')] }];
    },
  },
  {
    id: 'movements',
    label: 'Asset Movement',
    description: 'Assignments, returns, transfers, status changes and audit adjustments',
    filters: ['company', 'category', 'movementType', 'employee', 'location', 'from', 'to'],
    dateHint: 'Movement date',
    async load(f) {
      const rows = filterMovementsByLocation(
        await fetchAll(() => applyMovementFilters(supabase.from('v_movements').select('*'), f).order('created_at', { ascending: false })),
        f.location);
      return [{
        title: 'Asset movements', sheet: 'Movements',
        columns: [
          { key: 'created_at', label: 'Date', get: (r) => fmtDateTime(r.created_at) },
          { key: 'movement_type', label: 'Type', get: (r) => mv(r.movement_type) },
          C.tag, C.category, { key: 'company_code', label: 'Company' },
          { key: 'status', label: 'Status change', get: (r) => (r.from_status && r.from_status !== r.to_status ? `${st(r.from_status)} → ${st(r.to_status)}` : st(r.to_status)) },
          { key: 'employee_email', label: 'Employee' },
          { key: 'companies', label: 'Company move', get: (r) => (r.from_company && r.to_company && r.from_company !== r.to_company ? `${r.from_company} → ${r.to_company}` : '') },
          { key: 'locations', label: 'Location', get: (r) => (r.from_location_name && r.to_location_name && r.from_location_name !== r.to_location_name ? `${r.from_location_name} → ${r.to_location_name}` : r.to_location_name || r.from_location_name || '') },
          { key: 'notes', label: 'Notes' },
          { key: 'performed_by_email', label: 'By' },
        ],
        rows,
      }];
    },
  },
  {
    id: 'audit',
    label: 'Audit Report',
    description: 'Audit results, discrepancies and missing assets',
    filters: ['audit', 'company', 'category', 'auditResult', 'location', 'from', 'to'],
    dateHint: 'Audit start date',
    async load(f) {
      const audits = await fetchAll(() => {
        let aq = supabase.from('v_audits').select('*').order('started_at', { ascending: false });
        if (f.audit) aq = aq.eq('id', f.audit);
        if (f.company) aq = aq.eq('company_code', f.company);
        if (f.from) aq = aq.gte('started_at', f.from);
        if (f.to) aq = aq.lt('started_at', nextDay(f.to));
        return aq;
      });
      const ids = audits.map((a) => a.id);
      let items = [];
      if (ids.length) {
        items = await fetchAll(() => {
          let q = supabase.from('v_audit_items').select('*').in('audit_id', ids);
          if (f.company) q = q.eq('company_code', f.company);
          if (f.category) q = q.eq('category_id', f.category);
          if (f.location) q = q.or(`expected_location_id.eq.${f.location},found_location_id.eq.${f.location}`);
          if (f.auditResult === 'discrepancies' || !f.auditResult) q = q.neq('result', 'verified');
          else if (f.auditResult !== 'all') q = q.eq('result', f.auditResult);
          return q.order('audit_started_at', { ascending: false }).order('result');
        });
      }
      return [
        {
          title: 'Audits', sheet: 'Audits',
          columns: [
            { key: 'name', label: 'Audit' }, { key: 'company_code', label: 'Company', get: (r) => r.company_code || 'All' },
            { key: 'location_name', label: 'Location', get: (r) => r.location_name || 'All' },
            { key: 'status', label: 'Status' },
            { key: 'started_at', label: 'Started', get: (r) => fmtDate(r.started_at) },
            { key: 'completed_at', label: 'Completed', get: (r) => fmtDate(r.completed_at) },
            { key: 'total_items', label: 'Items' }, { key: 'verified_items', label: 'Verified' },
            { key: 'missing_items', label: 'Missing' }, { key: 'damaged_items', label: 'Damaged' },
            { key: 'wrong_location_items', label: 'Wrong loc.' }, { key: 'unexpected_items', label: 'Unexpected' },
            { key: 'pending_items', label: 'Pending' },
          ],
          rows: audits,
        },
        {
          title: f.auditResult === 'all' ? 'Audit items' : 'Discrepancies & findings', sheet: 'Findings',
          columns: [
            { key: 'audit_name', label: 'Audit' }, C.tag, C.category, { key: 'company_code', label: 'Company' }, C.serial,
            { key: 'result', label: 'Result', get: (r) => ar(r.result) },
            { key: 'expected_location_name', label: 'Expected location' }, { key: 'found_location_name', label: 'Found location' },
            { key: 'current_status', label: 'Current status', get: (r) => st(r.current_status) },
            { key: 'notes', label: 'Notes' },
          ],
          rows: items,
        },
      ];
    },
  },
  {
    id: 'damaged_lost',
    label: 'Damaged & Lost',
    description: 'Assets marked damaged, in repair or lost',
    filters: ['company', 'category', 'statusDL', 'location', 'from', 'to'],
    dateHint: 'Date status changed',
    async load(f) {
      const status = f.statusDL || ['damaged', 'lost', 'in_repair'];
      const rows = await fetchAll(assetsQ({ ...f, status, employee: '' }, 'status_changed_at'));
      return [{
        title: 'Damaged & lost assets', sheet: 'Damaged & Lost',
        columns: [C.company, C.category, C.tag, C.serial, C.brand, C.model, C.status,
          { key: 'status_changed_at', label: 'Since', get: (r) => fmtDate(r.status_changed_at) }, C.location, { key: 'notes', label: 'Notes' }],
        rows,
      }];
    },
  },
  {
    id: 'employee',
    label: 'Employee Assets',
    description: 'All assets held by an employee, plus assignment history',
    filters: ['employee', 'company', 'category', 'from', 'to'],
    dateHint: 'History date',
    async load(f) {
      if (!f.employee) {
        const [emps, assets] = await Promise.all([
          fetchAll(() => supabase.from('v_employees').select('*').order('email')),
          fetchAll(assetsQ({ company: f.company, category: f.category, status: 'assigned' }, null, false)),
        ]);
        const byEmp = new Map();
        assets.forEach((a) => {
          const list = byEmp.get(a.employee_id) || [];
          list.push(a);
          byEmp.set(a.employee_id, list);
        });
        const rows = emps.filter((e) => byEmp.has(e.id)).map((e) => {
          const list = byEmp.get(e.id);
          return { ...e, count: list.length, items: list.map((a) => `${a.category_name} (${a.asset_tag})`).join(', ') };
        });
        return [{
          title: 'Employees with assigned assets', sheet: 'Employees',
          columns: [{ key: 'full_name', label: 'Employee' }, { key: 'email', label: 'Email' }, { key: 'department', label: 'Department' },
            { key: 'count', label: 'Assets' }, { key: 'items', label: 'Items' }],
          rows,
        }];
      }
      const [current, history] = await Promise.all([
        fetchAll(assetsQ({ company: f.company, category: f.category, employee: f.employee, status: 'assigned' }, null)),
        fetchAll(() => applyMovementFilters(supabase.from('v_movements').select('*').in('movement_type', ['assigned', 'returned', 'status_changed']), f)
          .order('created_at', { ascending: false })),
      ]);
      return [
        {
          title: `Current assets — ${f.employee}`, sheet: 'Current assets',
          columns: [C.empName, C.empEmail, C.company, C.category, C.tag, C.serial,
            { key: 'model', label: 'Brand / Model', get: (r) => [r.brand, r.model].filter(Boolean).join(' ') },
            { key: 'assigned_at', label: 'Assigned', get: (r) => fmtDate(r.assigned_at) }],
          rows: current,
        },
        {
          title: 'Assignment history', sheet: 'History',
          columns: [{ key: 'created_at', label: 'Date', get: (r) => fmtDateTime(r.created_at) },
            { key: 'movement_type', label: 'Action', get: (r) => mv(r.movement_type) }, { key: 'employee_email', label: 'Employee' },
            C.tag, C.category, { key: 'company_code', label: 'Company' },
            { key: 'to_status', label: 'Result status', get: (r) => st(r.to_status) }, { key: 'notes', label: 'Notes' }],
          rows: history,
        },
      ];
    },
  },
  {
    id: 'company',
    label: 'Company Stock',
    description: 'Separate inventory report for each company (AS, CL, Shared)',
    filters: ['company', 'category', 'location'],
    async load(f, lookups) {
      const assets = await fetchAll(assetsQ({ company: f.company, category: f.category, location: f.location }, null));
      const sections = [];
      scopeCompanies(f, lookups).forEach((co) => {
        const own = assets.filter((a) => a.company_code === co);
        const rows = buildStockSummary({ assets: own, categories: scopeCategories(f, lookups), companies: [co] });
        const keys = ['total', 'available', 'assigned', 'in_repair', 'damaged', 'lost', 'retired'];
        sections.push({
          title: `${co} — stock by category`, sheet: `${co} summary`,
          columns: [{ key: 'category', label: 'Category' }, ...stockCols.filter((c) => keys.includes(c.key))],
          rows: [...rows, totalsRow(rows, keys)],
        });
        sections.push({
          title: `${co} — inventory`, sheet: `${co} inventory`,
          columns: [C.category, C.tag, C.serial, C.brand, C.model, C.status, C.empEmail, C.location],
          rows: own,
        });
      });
      return sections;
    },
  },
];
