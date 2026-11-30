import { supabase } from './supabase';

export async function unwrap(promise) {
  const { data, error } = await promise;
  if (error) throw error;
  return data;
}

/** Fetch every row of a query, paging past Supabase's 1000-row limit. `build` must return a fresh query. */
export async function fetchAll(build, pageSize = 1000) {
  let from = 0;
  let out = [];
  for (;;) {
    const { data, error } = await build().range(from, from + pageSize - 1);
    if (error) throw error;
    out = out.concat(data || []);
    if (!data || data.length < pageSize) return out;
    from += pageSize;
  }
}

export const nextDay = (isoDate) => {
  const d = new Date(`${isoDate}T00:00:00`);
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Applies shared filters to a v_assets query. */
export function applyAssetFilters(q, f = {}, dateField) {
  if (f.company) q = q.eq('company_code', f.company);
  if (f.category) q = q.eq('category_id', f.category);
  if (f.location) q = q.eq('location_id', f.location);
  if (f.status) q = Array.isArray(f.status) ? q.in('status', f.status) : q.eq('status', f.status);
  if (f.employee) q = q.ilike('employee_email', `%${f.employee.trim()}%`);
  if (dateField && f.from) q = q.gte(dateField, f.from);
  if (dateField && f.to) q = q.lt(dateField, nextDay(f.to));
  return q;
}

/** Applies shared filters to a v_movements query (location is filtered client-side). */
export function applyMovementFilters(q, f = {}) {
  if (f.company) q = q.or(`company_code.eq.${f.company},to_company.eq.${f.company}`);
  if (f.category) q = q.eq('category_id', f.category);
  if (f.movementType) q = q.eq('movement_type', f.movementType);
  if (f.employee) q = q.ilike('employee_email', `%${f.employee.trim()}%`);
  if (f.from) q = q.gte('created_at', f.from);
  if (f.to) q = q.lt('created_at', nextDay(f.to));
  return q;
}

export const filterMovementsByLocation = (rows, location) =>
  location
    ? rows.filter((m) => m.from_location_id === location || m.to_location_id === location || m.current_location_id === location)
    : rows;

export const rpc = (fn, args) => unwrap(supabase.rpc(fn, args));

const emptyRow = (company, category) => ({
  company,
  category_id: category?.id,
  category: category?.name ?? 'Unknown',
  threshold: category?.low_stock_threshold ?? 0,
  received: 0,
  transferred_in: 0,
  transferred_out: 0,
  returned: 0,
  total: 0,
  available: 0,
  assigned: 0,
  in_repair: 0,
  damaged: 0,
  lost: 0,
  retired: 0,
});

/**
 * Builds stock rows per company × category.
 * Current counts come from assets; received / returned / transferred come from movements.
 */
export function buildStockSummary({ assets = [], movements = [], categories = [], companies = [], includeEmpty = true }) {
  const catById = new Map(categories.map((c) => [c.id, c]));
  const map = new Map();
  const ensure = (company, categoryId) => {
    const k = `${company}|${categoryId}`;
    if (!map.has(k)) map.set(k, emptyRow(company, catById.get(categoryId) || { id: categoryId, name: 'Unknown' }));
    return map.get(k);
  };

  if (includeEmpty) companies.forEach((co) => categories.forEach((c) => ensure(co, c.id)));

  assets.forEach((a) => {
    const r = ensure(a.company_code, a.category_id);
    r[a.status] += 1;
    if (a.status !== 'retired') r.total += 1;
  });

  movements.forEach((m) => {
    if (m.movement_type === 'received') ensure(m.company_code, m.category_id).received += 1;
    else if (m.movement_type === 'returned') ensure(m.company_code, m.category_id).returned += 1;
    else if (m.movement_type === 'transferred' && m.from_company !== m.to_company) {
      ensure(m.from_company, m.category_id).transferred_out += 1;
      ensure(m.to_company, m.category_id).transferred_in += 1;
    }
  });

  return [...map.values()]
    .filter((r) => !companies.length || companies.includes(r.company))
    .filter((r) => !categories.length || catById.has(r.category_id))
    .sort((a, b) => a.company.localeCompare(b.company) || a.category.localeCompare(b.category));
}

export function totalsRow(rows, keys, labelKey = 'category', label = 'TOTAL') {
  const t = { [labelKey]: label, _total: true };
  keys.forEach((k) => (t[k] = rows.reduce((s, r) => s + (Number(r[k]) || 0), 0)));
  return t;
}
