export const STATUSES = {
  available: { label: 'Available', tone: 'green' },
  assigned: { label: 'Assigned', tone: 'blue' },
  in_repair: { label: 'In repair', tone: 'amber' },
  damaged: { label: 'Damaged', tone: 'orange' },
  lost: { label: 'Lost', tone: 'red' },
  retired: { label: 'Retired', tone: 'gray' },
};
export const STATUS_KEYS = Object.keys(STATUSES);

export const MOVEMENTS = {
  received: { label: 'Received', tone: 'green' },
  assigned: { label: 'Assigned', tone: 'blue' },
  returned: { label: 'Returned', tone: 'teal' },
  transferred: { label: 'Transferred', tone: 'purple' },
  status_changed: { label: 'Status changed', tone: 'amber' },
  updated: { label: 'Updated', tone: 'gray' },
  audited: { label: 'Audited', tone: 'indigo' },
};
export const MOVEMENT_KEYS = Object.keys(MOVEMENTS);

export const AUDIT_RESULTS = {
  pending: { label: 'Pending', tone: 'gray' },
  verified: { label: 'Verified', tone: 'green' },
  missing: { label: 'Missing', tone: 'red' },
  damaged: { label: 'Damaged', tone: 'orange' },
  wrong_location: { label: 'Wrong location', tone: 'amber' },
  unexpected: { label: 'Unexpected', tone: 'purple' },
};

export const AUDIT_STATUSES = {
  in_progress: { label: 'In progress', tone: 'blue' },
  completed: { label: 'Completed', tone: 'green' },
  cancelled: { label: 'Cancelled', tone: 'gray' },
};

export const CHART_COLORS = {
  available: '#16a34a',
  assigned: '#2563eb',
  in_repair: '#d97706',
  damaged: '#ea580c',
  lost: '#dc2626',
  retired: '#6b7280',
};
