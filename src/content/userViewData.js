// "Kullanıcı gözüyle": one record as another user sees it — record access, field access
// (profile + permission sets + groups, via lib/access.js) and the page layout they get.
// Pure (Node-tested); the panel view (userLensView.js) does the read-only queries.
import { escapeSoql } from '../lib/sfApi.js';
import { userFieldAccess, id15 } from '../lib/access.js';
import { tk, locale } from '../i18n/index.js';

export const MASTER_RECORD_TYPE = '012000000000000AAA';
const lit = (v) => `'${escapeSoql(v)}'`;

export const recordAccessQuery = (userId, recordId) => `SELECT RecordId, HasReadAccess, HasEditAccess, HasDeleteAccess, MaxAccessLevel
  FROM UserRecordAccess WHERE UserId = ${lit(userId)} AND RecordId = ${lit(recordId)}`;

/** Tooling: layout assignments of a profile for an object (standard name and/or 01I id). */
export const profileLayoutQuery = (objectNames, profileId) => `SELECT Id, LayoutId, Layout.Name, RecordTypeId, TableEnumOrId FROM ProfileLayout
  WHERE TableEnumOrId IN (${objectNames.map(lit).join(', ')}) AND ProfileId = ${lit(profileId)}`;

/** The assignment for a record type; records without one (or master) use the RecordTypeId-less row. */
export function pickLayout(rows, recordTypeId) {
  const rt = recordTypeId && id15(recordTypeId) !== id15(MASTER_RECORD_TYPE) ? id15(recordTypeId) : null;
  const isMaster = (r) => !r.RecordTypeId || id15(r.RecordTypeId) === id15(MASTER_RECORD_TYPE);
  return (rt && rows.find((r) => r.RecordTypeId && id15(r.RecordTypeId) === rt)) ?? rows.find(isMaster) ?? null;
}

export const STATUS_LABELS = { edit: tk('Düzenler'), read: tk('Yalnızca görür'), none: tk('Göremez') };

const notWritable = (d) => Boolean(d && (d.calculated || d.autoNumber || (!d.updateable && !d.createable)));

/**
 * Field list from the user's point of view.
 * @param {object} p
 * @param {string} p.sobject
 * @param {object[]} p.particles     EntityParticle rows
 * @param {object[]} p.permSets      assigned PermissionSet rows (ASSIGNED_PS_QUERY)
 * @param {object[]} p.fieldPerms    FieldPermissions rows of those sets
 * @param {Map} [p.groupNames]
 * @param {object[]} [p.describeFields]  describe().fields (labels, formula / system fields)
 * @param {{field: string, behavior: string|null}[]|null} [p.layoutFields]  from pageWeightData.layoutSummary
 * @param {object|null} [p.access]   UserRecordAccess row
 * @returns {{rows: object[], counts: {edit: number, read: number, none: number}}}
 */
export function userLensRows({ sobject, particles, permSets, fieldPerms, groupNames = new Map(), describeFields = [], layoutFields = null, access = null }) {
  const desc = new Map(describeFields.map((f) => [f.name, f]));
  const layout = layoutFields ? new Map(layoutFields.map((f) => [f.field, f.behavior])) : null;
  const base = userFieldAccess(sobject, particles, permSets, fieldPerms, groupNames);
  const rows = base.map((b) => {
    const d = desc.get(b.field);
    const fls = b.access === 'notPermissionable' ? (notWritable(d) ? 'read' : 'edit') : b.access;
    let status = fls;
    let reason = b.access === 'notPermissionable' ? tk('FLS uygulanmaz') : b.access === 'none' ? tk('Alan yetkisi yok') : '';
    if (access && !access.HasReadAccess) { status = 'none'; reason = tk('Kayda erişimi yok'); }
    else if (status === 'edit' && notWritable(d)) { status = 'read'; reason = tk('Alan yazılamaz (formül / sistem)'); }
    else if (status === 'edit' && access && !access.HasEditAccess) { status = 'read'; reason = tk('Kayıtta düzenleme yetkisi yok'); }
    else if (status === 'edit' && layout?.get(b.field) === 'Readonly') { status = 'read'; reason = tk('Layout\'ta salt-okunur'); }
    return {
      field: b.field, label: d?.label ?? b.label ?? b.field, type: d?.type ?? b.type, status, fls, reason,
      onLayout: layout ? layout.has(b.field) : null, behavior: layout?.get(b.field) ?? null,
      sources: b.sources, readOnlySources: b.readOnlySources,
    };
  });
  rows.sort((a, b) => String(a.label).localeCompare(String(b.label), locale()));
  const counts = { edit: 0, read: 0, none: 0 };
  rows.forEach((r) => counts[r.status]++);
  return { rows, counts };
}

/** Rows of one status (or 'all'), optionally only fields on the user's layout, filtered by a folded term. */
export function filterLensRows(rows, { status = 'all', layoutOnly = false, term = '', fold = (s) => String(s ?? '').toLowerCase() } = {}) {
  const q = fold(term.trim());
  return rows.filter((r) => (status === 'all' || r.status === status) && (!layoutOnly || r.onLayout)
    && (!q || fold(r.label).includes(q) || fold(r.field).includes(q)));
}
