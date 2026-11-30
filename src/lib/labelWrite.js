// Custom label writes (İstisna 7): ExternalString / ExternalStringLocalization create + update
// through toolingWrite. Kept apart from labels.js so the in-page panel never loads a write path.
import { toolingWrite } from './toolingWrite.js';
import { mapLimit } from './sfApi.js';
import { toDelimited } from './labels.js';
import { t, tk } from '../i18n/index.js';

export const WRITE_CONCURRENCY = 4;

/**
 * Runs ops [{row, method, sobject, id, body}] with limited concurrency; a failure never stops the rest.
 * signal.stopped skips ops not yet started. Returns {[row]: {status: ok|error, id?, message?}}.
 */
export async function runLabelWrites(client, ops, { concurrency = WRITE_CONCURRENCY, onProgress, signal, write = toolingWrite } = {}) {
  const results = {};
  let done = 0;
  await mapLimit(ops, concurrency, async (op) => {
    if (signal?.stopped) return;
    try {
      const res = await write(client, op.method, op.sobject, op.id, op.body);
      results[op.row] = { status: 'ok', id: res?.id ?? op.id ?? '' };
    } catch (err) {
      results[op.row] = { status: 'error', message: err?.message ?? String(err) };
    }
    onProgress?.(++done, ops.length);
  });
  return results;
}

const ACTION_TEXT = { create: tk('Yeni'), update: tk('Güncelleme'), same: tk('Değişiklik yok'), skip: tk('Atlandı'), error: tk('Hata') };
const actionText = (a) => (ACTION_TEXT[a] ? t(ACTION_TEXT[a]) : a);

/** Result CSV for every plan row: input name, planned action, outcome, record id, message. */
export function writeResultsCsv(planRows, results, { lang = false } = {}) {
  return toDelimited(planRows.map((r) => {
    const res = results[r.row];
    const outcome = res ? (res.status === 'ok' ? t('Başarılı') : t('Hata')) : r.action === 'create' || r.action === 'update' ? t('İşlenmedi') : actionText(r.action);
    return {
      [t('Satır')]: r.row + 1,
      Name: r.name,
      ...(lang ? { Language: r.lang ?? '' } : {}),
      [t('İşlem')]: actionText(r.action),
      [t('Sonuç')]: outcome,
      Id: res?.id ?? r.id ?? '',
      [t('Mesaj')]: res?.message ?? r.message ?? '',
    };
  }));
}
