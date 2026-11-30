// Metadata inventory of two orgs, matched by API name, with lazy content comparison.

import { diffFlows, diffValues, normalize } from './flowDiff.js';
import { t, tk, locale } from '../i18n/index.js';
import { listPermissionSets, loadPermissionSet, comparePermissions, permissionSetLabel } from './permissions.js';

const ns = (r, name) => (r.NamespacePrefix ? `${r.NamespacePrefix}__${name}` : name);

export function normalizeCode(body) {
  return String(body ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();
}

async function apexBodies(client, sobject) {
  return client.cached(`bodies:${sobject}`, async () => {
    const recs = await client.query(`SELECT Name, Body FROM ${sobject} WHERE NamespacePrefix = null`);
    return new Map(recs.map((r) => [r.Name, r.Body]));
  });
}

async function permSummary(client, item) {
  return client.cached(`perm:${item.id}`, () => loadPermissionSet(client, item.id));
}

/**
 * Each type: list(client) -> items {key, label, id, modified, by, extra}
 *            content(client, item) -> comparable value
 *            same(a, b) -> boolean
 */
export const COMPARE_TYPES = {
  flow: {
    label: 'Flow',
    async list(client) {
      const recs = await client.toolingQuery(
        `SELECT Id, DeveloperName, NamespacePrefix, ActiveVersionId, LatestVersionId, LatestVersion.MasterLabel,
                LatestVersion.VersionNumber, ActiveVersion.VersionNumber, LastModifiedDate, LastModifiedBy.Name
         FROM FlowDefinition`,
      );
      return recs.map((r) => ({
        key: ns(r, r.DeveloperName),
        label: r.LatestVersion?.MasterLabel ?? r.DeveloperName,
        id: r.Id,
        versionId: r.ActiveVersionId ?? r.LatestVersionId,
        extra: r.ActiveVersion ? t('aktif v{n}', { n: r.ActiveVersion.VersionNumber }) : t('taslak v{n}', { n: r.LatestVersion?.VersionNumber ?? '?' }),
        modified: r.LastModifiedDate,
        by: r.LastModifiedBy?.Name,
      }));
    },
    content: (client, item) => (item.versionId ? client.getFlowMetadata(item.versionId) : null),
    same(a, b) {
      const { summary } = diffFlows(a, b, { ignoreLayout: true });
      return summary.added + summary.removed + summary.modified === 0;
    },
  },
  apexClass: {
    label: tk('Apex Sınıfı'),
    async list(client) {
      const recs = await client.query('SELECT Id, Name, LastModifiedDate, LastModifiedBy.Name, ApiVersion FROM ApexClass WHERE NamespacePrefix = null');
      return recs.map((r) => ({ key: r.Name, label: r.Name, id: r.Id, extra: `API ${r.ApiVersion}`, modified: r.LastModifiedDate, by: r.LastModifiedBy?.Name }));
    },
    content: async (client, item) => (await apexBodies(client, 'ApexClass')).get(item.key),
    same: (a, b) => normalizeCode(a) === normalizeCode(b),
  },
  apexTrigger: {
    label: 'Apex Trigger',
    async list(client) {
      const recs = await client.query('SELECT Id, Name, TableEnumOrId, Status, LastModifiedDate, LastModifiedBy.Name FROM ApexTrigger WHERE NamespacePrefix = null');
      return recs.map((r) => ({ key: r.Name, label: r.Name, id: r.Id, extra: `${r.TableEnumOrId} · ${r.Status === 'Active' ? t('aktif') : t('pasif')}`, modified: r.LastModifiedDate, by: r.LastModifiedBy?.Name }));
    },
    content: async (client, item) => (await apexBodies(client, 'ApexTrigger')).get(item.key),
    same: (a, b) => normalizeCode(a) === normalizeCode(b),
  },
  validationRule: {
    label: 'Validation Rule',
    async list(client) {
      const recs = await client.toolingQuery(
        'SELECT Id, ValidationName, Active, EntityDefinition.QualifiedApiName, NamespacePrefix, LastModifiedDate, LastModifiedBy.Name FROM ValidationRule',
      );
      return recs.map((r) => {
        const obj = r.EntityDefinition?.QualifiedApiName ?? '?';
        return { key: `${obj}.${ns(r, r.ValidationName)}`, label: r.ValidationName, id: r.Id, extra: `${obj} · ${r.Active ? t('aktif') : t('pasif')}`, modified: r.LastModifiedDate, by: r.LastModifiedBy?.Name };
      });
    },
    content: (client, item) => client.cached(`vr:${item.id}`, () => client.toolingRecord('ValidationRule', item.id).then((r) => r.Metadata)),
    same: (a, b) => diffValues(normalize(a), normalize(b)).length === 0,
  },
  permissionSet: {
    label: 'Permission Set',
    async list(client) {
      const recs = await listPermissionSets(client);
      return recs.filter((r) => !r.IsOwnedByProfile && !r.NamespacePrefix && r.Type !== 'Session' && !r.Name.startsWith('X00'))
        .map((r) => ({ key: r.Name, label: r.Label, id: r.Id, extra: r.Type === 'Group' ? t('grup') : '' }));
    },
    content: permSummary,
    same: (a, b) => comparePermissions([a, b]).every((s) => s.diffCount === 0),
  },
  profile: {
    label: tk('Profil'),
    async list(client) {
      const recs = await listPermissionSets(client);
      return recs.filter((r) => r.IsOwnedByProfile).map((r) => ({ key: permissionSetLabel(r), label: permissionSetLabel(r), id: r.Id }));
    },
    content: permSummary,
    same: (a, b) => comparePermissions([a, b]).every((s) => s.diffCount === 0),
  },
};

/** Matches two inventories by key. Rows present in one org only are final immediately. */
export function mergeInventory(listA, listB) {
  const a = new Map(listA.map((i) => [i.key, i]));
  const b = new Map(listB.map((i) => [i.key, i]));
  const keys = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x.localeCompare(y, locale()));
  return keys.map((key) => {
    const ia = a.get(key);
    const ib = b.get(key);
    return {
      key,
      label: (ib ?? ia).label,
      a: ia,
      b: ib,
      status: !ia ? 'onlyB' : !ib ? 'onlyA' : 'pending',
    };
  });
}

export function countStatuses(rows) {
  const out = { same: 0, different: 0, onlyA: 0, onlyB: 0, pending: 0, error: 0 };
  for (const r of rows) out[r.status]++;
  return out;
}
