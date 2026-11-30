// The toolkit's only write path. Each method lists the Tooling objects / data endpoints it
// may touch; every caller confirms with the user first (see CLAUDE.md "İstisna" rules).
import { API_VERSION } from './sfApi.js';
import { t } from '../i18n/index.js';

export const WRITE_ALLOWLIST = {
  // FlowDefinition: activate / deactivate (İstisna 5). Flow: delete inactive versions (İstisna 5).
  // ExternalString(+Localization): custom labels and their translations (İstisna 7).
  PATCH: new Set(['ValidationRule', 'CustomField', 'TraceFlag', 'FlowDefinition', 'ExternalString', 'ExternalStringLocalization']),
  POST: new Set(['TraceFlag', 'DebugLevel', 'ExternalString', 'ExternalStringLocalization']),
  DELETE: new Set(['TraceFlag', 'ApexLog', 'Flow']),
};

// Data import (İstisna 4): sObject Collections and Bulk API 2.0 ingest jobs only.
// Paths are relative to /services/data/vXX.X/.
export const DATA_WRITE_ALLOWLIST = [
  ['POST', /^composite\/sobjects$/],
  ['PATCH', /^composite\/sobjects(\/\w+\/\w+)?$/],
  ['DELETE', /^composite\/sobjects\?ids=[A-Za-z0-9,]+&allOrNone=false$/],
  ['POST', /^jobs\/ingest$/],
  ['PUT', /^jobs\/ingest\/\w+\/batches$/],
  ['PATCH', /^jobs\/ingest\/\w+$/],
];

export const dataWriteAllowed = (method, path) => DATA_WRITE_ALLOWLIST.some(([m, re]) => m === method && re.test(path));

async function send(client, method, path, body, contentType = 'application/json') {
  const res = await fetch(client.base + path, {
    method,
    headers: { Authorization: `Bearer ${client.sid}`, 'Content-Type': contentType, Accept: 'application/json' },
    body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  if (res.status === 401) throw new Error(t('Oturum süresi dolmuş. Salesforce sekmesini yenileyip tekrar deneyin.'));
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.map?.((e) => e.message).join('\n') || data?.message || t('İşlem başarısız ({status})', { status: res.status }));
  client.cache.clear();
  return data;
}

export async function toolingWrite(client, method, sobject, id, body) {
  if (!WRITE_ALLOWLIST[method]?.has(sobject)) throw new Error(t('{sobject} için {method} izinli değil.', { sobject, method }));
  return send(client, method, `/services/data/${API_VERSION}/tooling/sobjects/${sobject}/${id ? `${id}` : ''}`, body);
}

/** Record writes for the data import module. `body` may be a string (CSV) with its content type. */
export async function dataWrite(client, method, path, body, contentType) {
  if (!dataWriteAllowed(method, path)) throw new Error(t('{method} {path} izinli değil.', { method, path: path.split('?')[0] }));
  return send(client, method, `/services/data/${API_VERSION}/${path}`, body, contentType);
}
