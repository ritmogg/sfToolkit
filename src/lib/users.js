import { escapeSoql } from './sfApi.js';

// System users Salesforce never lets an admin log in as.
const NO_LOGIN_TYPES = new Set(['AutomatedProcess', 'CloudIntegrationUser', 'Guest', 'LicenseManager']);

const FIELDS = 'Id, Name, Username, Email, IsActive, UserType, ProfileId, Profile.Name, UserRoleId, UserRole.Name, LastLoginDate';

/** @param {'active'|'inactive'|'all'} status */
export function userQuery(term, status = 'active', { orderBy = 'Name', limit = 200 } = {}) {
  const where = [];
  if (status === 'active') where.push('IsActive = true');
  if (status === 'inactive') where.push('IsActive = false');
  if (term) {
    const t = escapeSoql(term);
    where.push(`(Name LIKE '%${t}%' OR Username LIKE '%${t}%' OR Email LIKE '%${t}%' OR Profile.Name LIKE '%${t}%')`);
  }
  return `SELECT ${FIELDS} FROM User${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${orderBy} LIMIT ${limit}`;
}

export function canLoginAs(user, myUserId) {
  return Boolean(user.IsActive) && !NO_LOGIN_TYPES.has(user.UserType) && user.Id !== myUserId;
}

// Setup pages for a user's profile and role (paths are relative to the org host).
export const profileSetupUrl = (id) => `/lightning/setup/EnhancedProfiles/page?address=${encodeURIComponent(`/${id}`)}`;
export const roleSetupUrl = (id) => `/lightning/setup/Roles/page?address=${encodeURIComponent(`/${id}`)}`;
