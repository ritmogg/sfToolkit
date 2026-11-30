// IndexedDB storage for "Org Fotoğrafı" snapshots (browser only, the extension page's origin).
// Two stores so the list view never loads component lists: `meta` (small) and `items`.
// Every call rejects with a readable error when IndexedDB is unavailable (private window etc.).

import { pruneIds, snapshotMeta, KEEP_PER_ORG } from './snapshots.js';
import { t } from '../i18n/index.js';

const DB_NAME = 'sf-toolkit-snapshots';
const VERSION = 1;
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    let req;
    try {
      req = indexedDB.open(DB_NAME, VERSION);
    } catch (err) {
      reject(new Error(t('Tarayıcı deposu açılamadı: {message}', { message: err.message })));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' }).createIndex('orgId', 'orgId');
      if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error(t('Tarayıcı deposu açılamadı: {message}', { message: req.error?.message ?? t('bilinmeyen hata') })));
    req.onblocked = () => reject(new Error(t('Tarayıcı deposu başka bir sekmede kilitli; diğer SF Toolkit sekmelerini kapatıp yeniden deneyin.')));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

function tx(stores, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const trx = db.transaction(stores, mode);
    let out;
    Promise.resolve(fn(trx)).then((v) => { out = v; }, reject);
    trx.oncomplete = () => resolve(out);
    trx.onerror = () => reject(trx.error ?? new Error(t('Tarayıcı deposu hatası')));
    trx.onabort = () => reject(trx.error ?? new Error(t('Tarayıcı deposu işlemi iptal edildi (kota dolmuş olabilir).')));
  }));
}

const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

/** Every snapshot meta (all orgs), newest first. */
export async function listSnapshots() {
  const all = await tx(['meta'], 'readonly', (t) => req(t.objectStore('meta').getAll()));
  return all.sort((a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt));
}

/** Full snapshot (meta + items) or null. */
export async function getSnapshot(id) {
  return tx(['meta', 'items'], 'readonly', async (t) => {
    const [meta, data] = await Promise.all([req(t.objectStore('meta').get(id)), req(t.objectStore('items').get(id))]);
    return meta ? { ...meta, items: data?.items ?? [] } : null;
  });
}

/** Saves a snapshot and drops the oldest ones beyond `keep` per org. Returns {meta, removed}. */
export async function saveSnapshot(snap, keep = KEEP_PER_ORG) {
  const meta = snapshotMeta(snap);
  await tx(['meta', 'items'], 'readwrite', (t) => {
    t.objectStore('meta').put(meta);
    t.objectStore('items').put({ id: snap.id, items: snap.items });
  });
  const removed = pruneIds(await listSnapshots(), keep);
  if (removed.length) await deleteSnapshots(removed);
  return { meta, removed };
}

export async function deleteSnapshots(ids) {
  await tx(['meta', 'items'], 'readwrite', (t) => {
    for (const id of ids) {
      t.objectStore('meta').delete(id);
      t.objectStore('items').delete(id);
    }
  });
}
