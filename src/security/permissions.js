// Role-based permissions. Contextual checks (location, customer ownership,
// repair-order access) are applied in addition, in security/access.js.

export const PERMISSIONS = [
  'users:read', 'users:manage', 'locations:read', 'locations:manage', 'corporate:manage',
  'customers:read', 'customers:write', 'customers:pii',
  'vehicles:read', 'vehicles:write', 'vehicles:transfer',
  'appointments:read', 'appointments:write',
  'ros:read', 'ros:write', 'ros:dispatch', 'ros:close', 'ros:qc', 'ros:safety', 'ros:override',
  'inspections:read', 'inspections:write', 'inspections:complete', 'findings:correct',
  'evidence:read', 'evidence:write',
  'catalog:read', 'catalog:manage',
  'estimates:read', 'estimates:write', 'estimates:present', 'approvals:record',
  'memberships:read', 'memberships:sell', 'memberships:plans',
  'inventory:read', 'inventory:write', 'inventory:adjust', 'purchasing:manage', 'transfers:manage', 'parts:request',
  'jobs:execute', 'time:clock', 'time:correct',
  'invoices:read', 'invoices:write', 'invoices:post', 'payments:record', 'refunds:request', 'refunds:approve',
  'adjustments:create', 'reconciliation:manage',
  'messages:read', 'messages:send', 'messages:internal',
  'analytics:location', 'analytics:corporate', 'audit:read',
  'diagnostics:read', 'diagnostics:write', 'devices:manage', 'devices:command', 'devices:command_privileged',
  'techdata:read', 'techdata:manage', 'techdata:review',
  'fixes:read', 'fixes:verify', 'parts_intel:read', 'parts_intel:write',
  'forum:read', 'forum:write', 'forum:moderate',
  'fuel:read', 'fuel:write', 'predictive:read', 'predictive:manage',
  'ai:use', 'ai:review', 'ai:admin',
  'economics:customer_value', 'economics:location', 'economics:corporate', 'economics:config',
  'risk:alerts', 'risk:read', 'interventions:read', 'interventions:manage',
  'intelligence:vehicle', 'economics:adjust', 'economics:approve', 'referrals:read', 'referrals:manage',
  'portal:access'
];

const ADVISOR = [
  'users:read', 'locations:read',
  'customers:read', 'customers:write', 'customers:pii',
  'vehicles:read', 'vehicles:write', 'vehicles:transfer',
  'appointments:read', 'appointments:write',
  'ros:read', 'ros:write', 'ros:dispatch', 'ros:safety',
  'inspections:read', 'evidence:read', 'evidence:write',
  'catalog:read', 'estimates:read', 'estimates:write', 'estimates:present', 'approvals:record',
  'memberships:read', 'memberships:sell',
  'inventory:read', 'parts:request',
  'invoices:read', 'invoices:write', 'invoices:post', 'payments:record', 'refunds:request',
  'messages:read', 'messages:send', 'messages:internal',
  'diagnostics:read', 'techdata:read', 'fixes:read', 'parts_intel:read',
  'forum:read', 'forum:write', 'fuel:read', 'fuel:write', 'predictive:read',
  'ai:use', 'ai:review',
  'economics:customer_value', 'risk:alerts', 'intelligence:vehicle', 'referrals:read', 'referrals:manage'
];

const TECHNICIAN = [
  'users:read', 'locations:read',
  'customers:read', 'vehicles:read', 'appointments:read',
  'ros:read', 'ros:safety',
  'inspections:read', 'inspections:write', 'inspections:complete', 'findings:correct',
  'evidence:read', 'evidence:write',
  'catalog:read',
  'inventory:read', 'parts:request',
  'jobs:execute', 'time:clock',
  'messages:read', 'messages:internal',
  'diagnostics:read', 'diagnostics:write', 'devices:command',
  'techdata:read', 'fixes:read', 'parts_intel:read', 'parts_intel:write',
  'forum:read', 'forum:write', 'fuel:read', 'predictive:read',
  'ai:use', 'intelligence:vehicle'
];

const INSPECTION_TECH = [
  'users:read', 'locations:read',
  'customers:read', 'vehicles:read', 'appointments:read',
  'ros:read', 'ros:safety',
  'inspections:read', 'inspections:write', 'inspections:complete', 'findings:correct',
  'evidence:read', 'evidence:write',
  'diagnostics:read', 'techdata:read', 'fixes:read',
  'messages:read', 'messages:internal',
  'time:clock'
];

const QC = [
  'users:read', 'locations:read',
  'customers:read', 'vehicles:read', 'appointments:read',
  'ros:read', 'ros:qc', 'ros:safety',
  'inspections:read', 'evidence:read', 'evidence:write',
  'diagnostics:read', 'techdata:read', 'fixes:read',
  'jobs:execute', 'time:clock',
  'messages:read', 'messages:internal'
];

const PARTS = [
  'users:read', 'locations:read',
  'vehicles:read', 'ros:read', 'estimates:read', 'catalog:read',
  'inventory:read', 'inventory:write', 'inventory:adjust', 'purchasing:manage', 'transfers:manage', 'parts:request',
  'parts_intel:read', 'parts_intel:write',
  'messages:read', 'messages:internal', 'forum:read'
];

const ACCOUNTING = [
  'users:read', 'locations:read',
  'customers:read', 'customers:pii', 'vehicles:read', 'ros:read', 'estimates:read', 'catalog:read',
  'memberships:read', 'memberships:sell',
  'inventory:read',
  'invoices:read', 'invoices:write', 'invoices:post', 'payments:record', 'refunds:request', 'refunds:approve',
  'adjustments:create', 'reconciliation:manage',
  'messages:read', 'messages:send', 'messages:internal',
  'analytics:location', 'audit:read', 'intelligence:vehicle', 'economics:adjust', 'economics:approve'
];

const MANAGER = [...new Set([
  ...ADVISOR, ...TECHNICIAN, ...INSPECTION_TECH, ...QC, ...PARTS, ...ACCOUNTING,
  'users:manage', 'locations:manage', 'ros:close', 'ros:qc', 'ros:override', 'time:correct',
  'catalog:manage', 'devices:manage', 'devices:command_privileged',
  'techdata:manage', 'techdata:review', 'fixes:verify', 'forum:moderate', 'predictive:manage',
  'analytics:location', 'audit:read', 'ai:review',
  'economics:location', 'risk:read', 'interventions:read', 'interventions:manage'
])].filter(p => p !== 'portal:access');

const ADMIN = PERMISSIONS.filter(p => p !== 'portal:access');

// Corporate executive: read-only portfolio, location, plan and member/VIN economics and forecasts.
const EXECUTIVE = [
  'users:read', 'locations:read', 'customers:read', 'vehicles:read', 'memberships:read', 'ros:read', 'invoices:read',
  'analytics:location', 'analytics:corporate', 'economics:customer_value', 'economics:location', 'economics:corporate',
  'risk:alerts', 'risk:read', 'interventions:read', 'audit:read', 'intelligence:vehicle', 'referrals:read'
];

const CUSTOMER = ['portal:access'];

export const ROLE_PERMISSIONS = Object.freeze({
  advisor: new Set(ADVISOR),
  technician: new Set(TECHNICIAN),
  inspection_tech: new Set(INSPECTION_TECH),
  qc: new Set(QC),
  parts: new Set(PARTS),
  accounting: new Set(ACCOUNTING),
  manager: new Set(MANAGER),
  executive: new Set(EXECUTIVE),
  admin: new Set(ADMIN),
  customer: new Set(CUSTOMER)
});

export const hasPermission = (role, permission) => Boolean(ROLE_PERMISSIONS[role]?.has(permission));

export const permissionsFor = (role) => [...(ROLE_PERMISSIONS[role] || [])].sort();

// Technicians & inspection techs must never see prices, invoices, margins or financial data.
export const isTechNoPricing = (role) => ['technician', 'inspection_tech'].includes(role);

// Which roles a manager may create/edit; only admins manage managers and admins.
export const MANAGEABLE_ROLES = Object.freeze({
  admin: ['advisor', 'technician', 'inspection_tech', 'qc', 'parts', 'accounting', 'manager', 'executive', 'admin'],
  manager: ['advisor', 'technician', 'inspection_tech', 'qc', 'parts', 'accounting']
});
