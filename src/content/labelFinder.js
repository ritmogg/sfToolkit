// In-page helper: which custom label(s) produce a given visible text? Read-only; queries go through
// the panel's background bridge (api('toolingQuery', soql)). Labels are cached per org for the page.
//
// Integration (panel.js):
//   const { createLabelFinder } = await import(chrome.runtime.getURL('src/content/labelFinder.js'));
//   const labelFinder = createLabelFinder(api);              // once, next to `api`
//   const matches = await labelFinder.find(text, orgId);     // [{id, name, language, master, value, match, snippets}]
//   labelFinder.clear(orgId)                                 // after the user asks for a refresh
import { buildFinderIndex, findLabels, FINDER_LABELS_QUERY, FINDER_LOCALIZATIONS_QUERY } from '../lib/labels.js';

const TTL_MS = 10 * 60 * 1000;

/**
 * @param {(method: string, ...args: any[]) => Promise<any>} api  panel's background bridge
 * @returns {{find: (text: string, orgKey?: string, opts?: {limit?: number}) => Promise<object[]>, load: (orgKey?: string) => Promise<object>, clear: (orgKey?: string) => void}}
 */
export function createLabelFinder(api) {
  const cache = new Map(); // orgKey → {at, promise}

  function load(orgKey = location.host) {
    const hit = cache.get(orgKey);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
    const promise = Promise.all([
      api('toolingQuery', FINDER_LABELS_QUERY),
      api('toolingQuery', FINDER_LOCALIZATIONS_QUERY).catch(() => []),
    ]).then(([labels, locs]) => ({ index: buildFinderIndex(labels ?? [], locs ?? []), count: labels?.length ?? 0 }));
    promise.catch(() => cache.delete(orgKey));
    cache.set(orgKey, { at: Date.now(), promise });
    return promise;
  }

  async function find(text, orgKey = location.host, opts = {}) {
    const { index } = await load(orgKey);
    return findLabels(index, text, opts);
  }

  const clear = (orgKey) => (orgKey ? cache.delete(orgKey) : cache.clear());
  return { find, load, clear };
}
