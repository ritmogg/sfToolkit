// The toolkit's only write path. Each method lists the Tooling objects it may touch;
// every caller confirms with the user first (see CLAUDE.md "İstisna" rules).
import { API_VERSION } from './sfApi.js';

export const WRITE_ALLOWLIST = {
  PATCH: new Set(['ValidationRule', 'CustomField', 'TraceFlag']),
  POST: new Set(['TraceFlag', 'DebugLevel']),
  DELETE: new Set(['TraceFlag', 'ApexLog']),
};

export async function toolingWrite(client, method, sobject, id, body) {
  if (!WRITE_ALLOWLIST[method]?.has(sobject)) throw new Error(`${sobject} için ${method} izinli değil.`);
  const path = `/services/data/${API_VERSION}/tooling/sobjects/${sobject}/${id ? `${id}` : ''}`;
  const res = await fetch(client.base + path, {
    method,
    headers: { Authorization: `Bearer ${client.sid}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) throw new Error('Oturum süresi dolmuş. Salesforce sekmesini yenileyip tekrar deneyin.');
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.map?.((e) => e.message).join('\n') || `İşlem başarısız (${res.status})`);
  client.cache.clear();
  return data;
}
