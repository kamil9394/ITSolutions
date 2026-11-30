import { useLookups } from '../context/LookupsContext';
import { STATUSES } from '../lib/constants';

export function CompanySelect({ value, onChange, allLabel = 'DSV (AS + CL)', required, ...rest }) {
  const { companies } = useLookups();
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)} required={required} {...rest}>
      {!required && <option value="">{allLabel}</option>}
      {required && !value && <option value="">Select company…</option>}
      {companies.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
    </select>
  );
}

export function CategorySelect({ value, onChange, allLabel = 'All categories', required, ...rest }) {
  const { categories } = useLookups();
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)} required={required} {...rest}>
      <option value="">{required ? 'Select category…' : allLabel}</option>
      {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  );
}

export function LocationSelect({ value, onChange, allLabel = 'All locations', ...rest }) {
  const { locations } = useLookups();
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{allLabel}</option>
      {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </select>
  );
}

export function StatusSelect({ value, onChange, allLabel = 'All statuses', only, ...rest }) {
  const keys = only || Object.keys(STATUSES);
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{allLabel}</option>
      {keys.map((k) => <option key={k} value={k}>{STATUSES[k].label}</option>)}
    </select>
  );
}

export function Field({ label, hint, children, span }) {
  return (
    <label className={`field ${span ? `span-${span}` : ''}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}
