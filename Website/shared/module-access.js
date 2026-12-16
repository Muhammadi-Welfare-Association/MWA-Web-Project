import catalog from '../functions/adminModules.json';
export const ADMIN_MODULES = catalog.modules;
export const OWNER_EMAIL = 'admin@muhammadiwelfare.org.au';
export const MEMBERSHIP_FINANCIAL_OFFICES = catalog.membershipFinancialOffices;
export const MEMBERSHIP_RESTRICTED_MODULES = catalog.membershipRestrictedModules;
export const membershipOfficeEligible = (entry) =>
  MEMBERSHIP_FINANCIAL_OFFICES.includes(entry?.membershipOffice);
export const availableModules = (office) =>
  ADMIN_MODULES.filter(
    (m) =>
      !MEMBERSHIP_RESTRICTED_MODULES.includes(m.id) ||
      membershipOfficeEligible({ membershipOffice: office })
  );
export function effectiveModules(entry) {
  if (!entry) return [];
  if (!Object.hasOwn(entry, 'modules')) return [...catalog.legacyModules];
  return Array.isArray(entry.modules)
    ? entry.modules.filter(
        (id) =>
          ADMIN_MODULES.some((m) => m.id === id) &&
          (!MEMBERSHIP_RESTRICTED_MODULES.includes(id) || membershipOfficeEligible(entry))
      )
    : [];
}
export function accessActive(entry, now = Date.now()) {
  if (entry?.accessExpiresAt == null) return true;
  const v = entry.accessExpiresAt;
  const until = typeof v.toMillis === 'function' ? v.toMillis() : new Date(v).getTime();
  return Number.isFinite(until) && now < until;
}
export function permittedModules(email, entry, isAdmin) {
  return !isAdmin
    ? []
    : email?.toLowerCase() === OWNER_EMAIL
      ? ADMIN_MODULES.map((m) => m.id)
      : accessActive(entry)
        ? effectiveModules(entry)
        : [];
}
