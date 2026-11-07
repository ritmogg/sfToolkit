// Debug log recording: USER_DEBUG trace flags and the toolkit's debug level.
import { escapeSoql } from './sfApi.js';
import { toolingWrite } from './toolingWrite.js';

export const DEBUG_LEVEL_NAME = 'SF_Toolkit';
export const DEBUG_LEVEL = {
  ApexCode: 'FINE', ApexProfiling: 'INFO', Callout: 'INFO', Database: 'INFO', System: 'DEBUG',
  Validation: 'INFO', Visualforce: 'INFO', Workflow: 'INFO',
};
export const MAX_MINUTES = 24 * 60;

export async function listTraceFlags(client) {
  const flags = await client.toolingQuery(
    `SELECT Id, TracedEntityId, LogType, StartDate, ExpirationDate, DebugLevel.MasterLabel
     FROM TraceFlag WHERE LogType = 'USER_DEBUG' ORDER BY ExpirationDate DESC`,
  );
  const userIds = [...new Set(flags.map((f) => f.TracedEntityId).filter((id) => id.startsWith('005')))];
  const names = new Map();
  if (userIds.length) {
    const users = await client.query(`SELECT Id, Name FROM User WHERE Id IN ('${userIds.map(escapeSoql).join("','")}')`);
    users.forEach((u) => names.set(u.Id, u.Name));
  }
  return flags.map((f) => ({ ...f, name: names.get(f.TracedEntityId) ?? f.TracedEntityId }));
}

/** Remaining minutes of an active flag, or 0. */
export function minutesLeft(flag, now = Date.now()) {
  if (!flag) return 0;
  const start = flag.StartDate ? Date.parse(flag.StartDate) : 0;
  const end = Date.parse(flag.ExpirationDate);
  return start <= now && end > now ? Math.ceil((end - now) / 60000) : 0;
}

/** The newest flag for a user (Salesforce allows one per traced entity). */
export const flagFor = (flags, userId) => flags.find((f) => f.TracedEntityId === userId) ?? null;

async function ensureDebugLevel(client) {
  const [existing] = await client.toolingQuery(`SELECT Id FROM DebugLevel WHERE DeveloperName = '${DEBUG_LEVEL_NAME}'`);
  if (existing) return existing.Id;
  const created = await toolingWrite(client, 'POST', 'DebugLevel', null, { DeveloperName: DEBUG_LEVEL_NAME, MasterLabel: DEBUG_LEVEL_NAME, ...DEBUG_LEVEL });
  return created.id;
}

/** Starts (or extends) log recording for a user for `minutes`. */
export async function startLogging(client, userId, minutes, flags) {
  const now = new Date();
  const until = new Date(now.getTime() + Math.min(minutes, MAX_MINUTES) * 60000);
  const existing = flagFor(flags, userId);
  if (existing) {
    // An existing flag must be reused; Salesforce rejects overlapping flags per user.
    await toolingWrite(client, 'PATCH', 'TraceFlag', existing.Id, { StartDate: now.toISOString(), ExpirationDate: until.toISOString() });
    return;
  }
  const debugLevelId = await ensureDebugLevel(client);
  await toolingWrite(client, 'POST', 'TraceFlag', null, {
    TracedEntityId: userId, LogType: 'USER_DEBUG', DebugLevelId: debugLevelId, StartDate: now.toISOString(), ExpirationDate: until.toISOString(),
  });
}

export function stopLogging(client, flagId) {
  return toolingWrite(client, 'DELETE', 'TraceFlag', flagId);
}

/**
 * Deletes debug logs (ApexLog), a few at a time. Keeps going past failures.
 * @returns {Promise<{deleted: string[], failed: {id: string, message: string}[]}>}
 */
export async function deleteLogs(client, ids, concurrency = 5) {
  const queue = [...new Set(ids)];
  const deleted = [];
  const failed = [];
  const worker = async () => {
    while (queue.length) {
      const id = queue.shift();
      try {
        await toolingWrite(client, 'DELETE', 'ApexLog', id);
        deleted.push(id);
      } catch (err) {
        failed.push({ id, message: err.message });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return { deleted, failed };
}
