import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';

/**
 * columns: [{ key, label, get?(row), render?(row), align?, sortable? }]
 */
export default function DataTable({ columns, rows, loading, empty = 'No records found', onRowClick, rowKey = 'id', maxRows, dense }) {
  const [sort, setSort] = useState(null);

  const sorted = useMemo(() => {
    if (!sort || !rows) return rows || [];
    const col = columns.find((c) => c.key === sort.key);
    const val = (r) => (col?.get ? col.get(r) : r[sort.key]);
    const totals = rows.filter((r) => r._total);
    const body = rows.filter((r) => !r._total);
    body.sort((a, b) => {
      const x = val(a);
      const y = val(b);
      if (x == null || x === '') return 1;
      if (y == null || y === '') return -1;
      const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
      return sort.dir === 'asc' ? r : -r;
    });
    return [...body, ...totals];
  }, [rows, sort, columns]);

  const shown = maxRows ? sorted.slice(0, maxRows) : sorted;

  const toggle = (key) =>
    setSort((s) => (s?.key === key ? (s.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: 'asc' }));

  return (
    <div className="table-wrap">
      <table className={`table ${dense ? 'table-dense' : ''}`}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.align === 'right' ? 'right' : ''} onClick={() => c.sortable !== false && toggle(c.key)}>
                <span className="th-inner">
                  {c.label}
                  {sort?.key === c.key && (sort.dir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading && !rows?.length ? (
            <tr><td colSpan={columns.length} className="muted center pad">Loading…</td></tr>
          ) : !shown.length ? (
            <tr><td colSpan={columns.length} className="muted center pad">{empty}</td></tr>
          ) : (
            shown.map((r, i) => (
              <tr
                key={r[rowKey] ?? i}
                className={`${onRowClick && !r._total ? 'clickable' : ''} ${r._total ? 'total-row' : ''}`}
                onClick={() => onRowClick && !r._total && onRowClick(r)}
              >
                {columns.map((c) => (
                  <td key={c.key} className={c.align === 'right' ? 'right' : ''}>
                    {c.render ? c.render(r) : c.get ? c.get(r) : r[c.key] ?? ''}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
      {maxRows && sorted.length > maxRows && (
        <div className="muted small pad-x">Showing first {maxRows} of {sorted.length} rows — export to see everything.</div>
      )}
    </div>
  );
}
