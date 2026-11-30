import { STATUSES, MOVEMENTS, AUDIT_RESULTS, AUDIT_STATUSES } from '../lib/constants';

const maps = { status: STATUSES, movement: MOVEMENTS, result: AUDIT_RESULTS, audit: AUDIT_STATUSES };

export default function Badge({ kind = 'status', value, children, tone }) {
  const def = maps[kind]?.[value];
  return <span className={`badge badge-${tone || def?.tone || 'gray'}`}>{children ?? def?.label ?? value}</span>;
}
