// Validation rules and formula fields: listing, loading and (the toolkit's one
// metadata write) saving through the Tooling API. Saving is limited to the two
// types below and is only called after the user confirms a diff.
import { escapeSoql } from './sfApi.js';
import { toolingWrite } from './toolingWrite.js';
import { t, tk, locale } from '../i18n/index.js';

export const WRITABLE_TYPES = new Set(['ValidationRule', 'CustomField']);

/** Validation rules (Tooling) and formula fields (describe) of one object. */
export async function listFormulaItems(client, sobject) {
  const [rules, describe] = await Promise.all([
    client.toolingQuery(
      `SELECT Id, ValidationName, Active, Description, NamespacePrefix, LastModifiedDate, LastModifiedBy.Name
       FROM ValidationRule WHERE EntityDefinition.QualifiedApiName = '${escapeSoql(sobject)}' ORDER BY ValidationName`,
    ),
    client.describe(sobject),
  ]);
  return {
    label: describe.label,
    fields: describe.fields,
    rules: rules.map((r) => ({
      kind: 'rule', key: `rule:${r.Id}`, id: r.Id, name: r.ValidationName, active: r.Active, description: r.Description,
      managed: Boolean(r.NamespacePrefix), modified: r.LastModifiedDate, by: r.LastModifiedBy?.Name,
    })),
    formulas: describe.fields.filter((f) => f.calculatedFormula).map((f) => ({
      kind: 'field', key: `field:${f.name}`, name: f.name, label: f.label, type: f.type, formula: f.calculatedFormula,
    })).sort((a, b) => a.label.localeCompare(b.label, locale())),
  };
}

/** Editable view of a validation rule: { id, type, fullName, metadata, formula }. */
export async function loadRule(client, id) {
  const rec = await client.toolingRecord('ValidationRule', id);
  return { id, type: 'ValidationRule', fullName: rec.FullName, metadata: rec.Metadata, formula: rec.Metadata.errorConditionFormula ?? '' };
}

/** Editable view of a custom formula field. */
export async function loadFormulaField(client, sobject, fieldName) {
  const [entity] = await client.toolingQuery(`SELECT DurableId FROM EntityDefinition WHERE QualifiedApiName = '${escapeSoql(sobject)}'`);
  if (!entity) throw new Error(t('{sobject} nesnesi bulunamadı.', { sobject }));
  const parts = fieldName.replace(/__c$/, '').split('__');
  const developerName = parts.at(-1);
  const namespace = parts.length > 1 ? parts[0] : null;
  const [field] = await client.toolingQuery(
    `SELECT Id, NamespacePrefix FROM CustomField WHERE TableEnumOrId = '${escapeSoql(entity.DurableId)}' AND DeveloperName = '${escapeSoql(developerName)}'`,
  ).then((rows) => rows.filter((r) => (r.NamespacePrefix ?? null) === namespace));
  if (!field) throw new Error(t('{fieldName} alanının metadata kaydı bulunamadı (standart alanlar düzenlenemez).', { fieldName }));
  const rec = await client.toolingRecord('CustomField', field.Id);
  return { id: field.Id, type: 'CustomField', fullName: rec.FullName, metadata: rec.Metadata, formula: rec.Metadata.formula ?? '', managed: Boolean(namespace) };
}

const RULE_PROPS = [['errorConditionFormula', tk('Formül')], ['errorMessage', tk('Hata mesajı')], ['errorDisplayField', tk('Hata konumu')], ['active', tk('Aktif')], ['description', tk('Açıklama')]];
const FIELD_PROPS = [['formula', tk('Formül')], ['description', tk('Açıklama')], ['inlineHelpText', tk('Yardım metni')]];

/** Changed properties between the loaded metadata and the edited one, for the confirm step. */
export function metadataChanges(type, before, after) {
  const props = type === 'ValidationRule' ? RULE_PROPS : FIELD_PROPS;
  const norm = (v) => (v === null || v === undefined ? '' : v);
  return props
    .filter(([key]) => norm(before[key]) !== norm(after[key]))
    .map(([key, label]) => ({ key, label: t(label), before: norm(before[key]), after: norm(after[key]) }));
}

/** PATCH the Tooling metadata. Only for confirmed edits of the writable types. */
export async function saveMetadata(client, { type, id, fullName, metadata }) {
  if (!WRITABLE_TYPES.has(type)) throw new Error(t('{type} düzenlenemez.', { type }));
  await toolingWrite(client, 'PATCH', type, id, { FullName: fullName, Metadata: metadata });
}
