// Loads profile / permission set access and compares several of them side by side.
// Each column may come from a different org, so everything is keyed by API name, never Id.

import { escapeSoql } from './sfApi.js';

export const OBJECT_FLAGS = [
  ['PermissionsRead', 'R', 'Okuma'],
  ['PermissionsCreate', 'C', 'Oluşturma'],
  ['PermissionsEdit', 'E', 'Düzenleme'],
  ['PermissionsDelete', 'D', 'Silme'],
  ['PermissionsViewAllRecords', 'VA', 'Tümünü Görme'],
  ['PermissionsModifyAllRecords', 'MA', 'Tümünü Değiştirme'],
];

export const SETUP_ENTITY_TYPES = {
  ApexClass: { label: 'Apex Sınıfları', soql: 'SELECT Id, Name, NamespacePrefix FROM ApexClass', name: (r) => qualified(r, r.Name) },
  ApexPage: { label: 'Visualforce Sayfaları', soql: 'SELECT Id, Name, NamespacePrefix FROM ApexPage', name: (r) => qualified(r, r.Name) },
  CustomPermission: { label: 'Custom Permission\'lar', soql: 'SELECT Id, DeveloperName, NamespacePrefix FROM CustomPermission', name: (r) => qualified(r, r.DeveloperName) },
  ConnectedApplication: { label: 'Connected App\'ler', soql: 'SELECT Id, Name FROM ConnectedApplication', name: (r) => r.Name },
  TabSet: { label: 'Uygulamalar', soql: 'SELECT ApplicationId, Name FROM AppMenuItem', idField: 'ApplicationId', name: (r) => r.Name },
  FlowDefinition: { label: 'Flow Erişimi', soql: 'SELECT DurableId, ApiName FROM FlowDefinitionView', idField: 'DurableId', name: (r) => r.ApiName },
};

function qualified(r, name) {
  return r.NamespacePrefix ? `${r.NamespacePrefix}__${name}` : name;
}

export function permissionSetLabel(ps) {
  return ps.IsOwnedByProfile ? ps.Profile?.Name ?? ps.Label : ps.Label;
}

export function permissionSetKind(ps) {
  if (ps.IsOwnedByProfile) return 'profile';
  if (ps.Type === 'Group') return 'group';
  return 'permset';
}

export async function listPermissionSets(client) {
  return client.cached('permsets', async () => {
    try {
      return await client.query('SELECT Id, Name, Label, IsOwnedByProfile, Profile.Name, NamespacePrefix, Type FROM PermissionSet ORDER BY Label');
    } catch {
      return client.query('SELECT Id, Name, Label, IsOwnedByProfile, Profile.Name, NamespacePrefix FROM PermissionSet ORDER BY Label');
    }
  });
}

async function userPermissionFields(client) {
  const d = await client.describe('PermissionSet');
  return d.fields
    .filter((f) => f.type === 'boolean' && f.name.startsWith('Permissions'))
    .map((f) => ({ name: f.name, label: f.label }));
}

async function resolveSetupNames(client, rows) {
  const byType = new Map();
  for (const r of rows) {
    if (!byType.has(r.SetupEntityType)) byType.set(r.SetupEntityType, []);
    byType.get(r.SetupEntityType).push(r.SetupEntityId);
  }
  const out = new Map();
  for (const [type, ids] of byType) {
    const def = SETUP_ENTITY_TYPES[type];
    const names = new Set();
    if (!def) {
      ids.forEach((id) => names.add(id));
    } else {
      const idField = def.idField ?? 'Id';
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200).map((id) => `'${escapeSoql(id)}'`).join(',');
        try {
          const recs = await client.query(`${def.soql} WHERE ${idField} IN (${chunk})`);
          recs.forEach((r) => names.add(def.name(r)));
        } catch {
          ids.slice(i, i + 200).forEach((id) => names.add(id));
        }
      }
    }
    out.set(type, names);
  }
  return out;
}

/** Everything one profile / permission set grants, keyed by API names. */
export async function loadPermissionSet(client, id) {
  const fields = await userPermissionFields(client);
  const q = (soql) => client.query(soql);
  const pid = escapeSoql(id);
  // The full record carries every Permissions* flag; listing ~500 fields in SOQL overflows the URL.
  const [[ps], full, objects, fieldPerms, setup, tabs] = await Promise.all([
    q(`SELECT Id, Name, Label, IsOwnedByProfile, Profile.Name FROM PermissionSet WHERE Id = '${pid}'`),
    client.getRecord('PermissionSet', id),
    q(`SELECT SobjectType, ${OBJECT_FLAGS.map(([f]) => f).join(', ')} FROM ObjectPermissions WHERE ParentId = '${pid}'`),
    q(`SELECT Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE ParentId = '${pid}'`),
    q(`SELECT SetupEntityId, SetupEntityType FROM SetupEntityAccess WHERE ParentId = '${pid}'`),
    q(`SELECT Name, Visibility FROM PermissionSetTabSetting WHERE ParentId = '${pid}'`).catch(() => []),
  ]);
  if (!ps) throw new Error('Permission set bulunamadı.');
  return {
    info: ps,
    userPermLabels: new Map(fields.map((f) => [f.name, f.label])),
    user: new Map(fields.map((f) => [f.name, full[f.name] === true])),
    objects: new Map(objects.map((o) => [o.SobjectType, OBJECT_FLAGS.map(([f, code]) => (o[f] ? code : '')).filter(Boolean).join(' ')])),
    fields: new Map(fieldPerms.map((f) => [f.Field, f.PermissionsEdit ? 'Düzenleme' : f.PermissionsRead ? 'Okuma' : ''])),
    setup: await resolveSetupNames(client, setup),
    tabs: new Map(tabs.map((t) => [t.Name, t.Visibility])),
  };
}

const TAB_VISIBILITY = { DefaultOn: 'Varsayılan Açık', DefaultOff: 'Varsayılan Kapalı', Hidden: 'Gizli' };

function section(id, title, keys, valueOf, labelOf = (k) => k, subOf = () => null) {
  const rows = [...keys].sort((a, b) => String(labelOf(a)).localeCompare(String(labelOf(b)), 'tr')).map((key) => {
    const values = valueOf(key);
    const differs = values.some((v) => v !== values[0]);
    return { key, label: labelOf(key), sub: subOf(key), values, differs };
  });
  return { id, title, rows, diffCount: rows.filter((r) => r.differs).length };
}

/**
 * Side-by-side comparison of loaded permission sets.
 * Values are display strings; '' means no access.
 */
export function comparePermissions(columns) {
  const union = (pick) => new Set(columns.flatMap((c) => [...pick(c)]));
  const userLabels = new Map(columns.flatMap((c) => [...c.userPermLabels]));
  const sections = [];

  // Only list system permissions that at least one column grants.
  const userKeys = [...union((c) => c.user.keys())].filter((k) => columns.some((c) => c.user.get(k)));
  sections.push(section('user', 'Sistem Yetkileri', userKeys,
    (k) => columns.map((c) => (c.user.get(k) ? '✓' : '')),
    (k) => userLabels.get(k) ?? k, (k) => k));

  sections.push(section('objects', 'Nesne Yetkileri', union((c) => c.objects.keys()),
    (k) => columns.map((c) => c.objects.get(k) ?? '')));

  sections.push(section('fields', 'Alan Yetkileri', union((c) => c.fields.keys()),
    (k) => columns.map((c) => c.fields.get(k) ?? '')));

  const setupTypes = union((c) => c.setup.keys());
  for (const type of setupTypes) {
    sections.push(section(`setup:${type}`, SETUP_ENTITY_TYPES[type]?.label ?? type,
      union((c) => c.setup.get(type) ?? []),
      (k) => columns.map((c) => (c.setup.get(type)?.has(k) ? '✓' : ''))));
  }

  sections.push(section('tabs', 'Sekme Ayarları', union((c) => c.tabs.keys()),
    (k) => columns.map((c) => TAB_VISIBILITY[c.tabs.get(k)] ?? c.tabs.get(k) ?? '')));

  return sections.filter((s) => s.rows.length);
}
