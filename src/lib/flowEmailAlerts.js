// Email alerts used by a flow, with the email template each one sends, so Flow Builder can
// link straight to the template. Read-only (Tooling + SOQL queries).
import { escapeSoql } from './sfApi.js';

const quoted = (values) => values.map((v) => `'${escapeSoql(v)}'`).join(',');
const id15 = (id) => (id ? String(id).slice(0, 15) : null);

/** Email alert action elements of a flow version's metadata: actionName is "Object.AlertName". */
export function emailAlertCalls(meta) {
  return (meta?.actionCalls ?? [])
    .filter((a) => a.actionType === 'emailAlert' && a.actionName)
    .map((a) => {
      const dot = a.actionName.indexOf('.');
      return {
        element: a.name,
        label: a.label ?? a.name,
        actionName: a.actionName,
        object: dot > 0 ? a.actionName.slice(0, dot) : null,
        alert: dot > 0 ? a.actionName.slice(dot + 1) : a.actionName,
      };
    });
}

/** Lightning URLs (relative to the org's Lightning host) for an alert and a template. */
export function alertLinks({ alertId, template }) {
  const ok = (id) => /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(id ?? '');
  return {
    alert: ok(alertId) ? `/lightning/setup/WorkflowEmails/page?address=${encodeURIComponent(`/${alertId}`)}` : null,
    template: !template || !ok(template.id) ? null
      : template.lightning
        ? `/lightning/r/EmailTemplate/${template.id}/view`
        : `/lightning/setup/CommunicationTemplatesEmail/page?address=${encodeURIComponent(`/${template.id}`)}`,
  };
}

/**
 * Matches the flow's alert actions to WorkflowAlert records (object + name, namespace allowed)
 * and their templates.
 */
export function joinAlerts(calls, alerts, templates) {
  const tplById = new Map(templates.map((t) => [id15(t.Id), t]));
  const key = (obj, name) => `${obj ?? ''}.${name}`.toLowerCase();
  const byKey = new Map();
  for (const a of alerts) {
    const name = `${a.NamespacePrefix ? `${a.NamespacePrefix}__` : ''}${a.DeveloperName}`;
    const obj = a.EntityDefinition?.QualifiedApiName ?? null;
    byKey.set(key(obj, name), a);
    byKey.set(key(obj, a.DeveloperName), byKey.get(key(obj, a.DeveloperName)) ?? a);
  }
  return calls.map((c) => {
    const a = byKey.get(key(c.object, c.alert)) ?? null;
    const t = a ? tplById.get(id15(a.TemplateId)) ?? null : null;
    const template = t ? { id: t.Id, name: t.Name, apiName: t.DeveloperName, folder: t.FolderName ?? null, lightning: t.UiType === 'SFX' } : null;
    return { ...c, alertId: a?.Id ?? null, description: a?.Description ?? null, template, links: alertLinks({ alertId: a?.Id, template }) };
  });
}

/** @param {string} flowId flow version (301…) or definition (300…) id from Flow Builder's URL */
export async function flowEmailAlerts(client, flowId) {
  let versionId = flowId;
  if (String(flowId).startsWith('300')) {
    const def = await client.getDefinition(flowId);
    versionId = def.LatestVersionId ?? def.ActiveVersionId;
  }
  const calls = emailAlertCalls(await client.getFlowMetadata(versionId));
  if (!calls.length) return [];
  const names = [...new Set(calls.map((c) => c.alert.replace(/^\w+?__/, '')))];
  const alerts = await client.toolingQuery(`SELECT Id, DeveloperName, NamespacePrefix, EntityDefinition.QualifiedApiName, TemplateId, Description FROM WorkflowAlert WHERE DeveloperName IN (${quoted(names)})`);
  const tplIds = [...new Set(alerts.map((a) => a.TemplateId).filter(Boolean))];
  const templates = tplIds.length
    ? await client.query(`SELECT Id, Name, DeveloperName, FolderName, UiType FROM EmailTemplate WHERE Id IN (${quoted(tplIds)})`)
    : [];
  return joinAlerts(calls, alerts, templates);
}
