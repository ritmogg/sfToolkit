// Structural diff for Salesforce Flow metadata (Tooling API `Flow.Metadata` JSON).
// Pure functions only — no chrome.* APIs — so it can be unit tested in Node.

export const CATEGORY_LABELS = {
  settings: 'Flow Ayarları',
  element: 'Akış Elemanları',
  resource: 'Kaynaklar',
};

// Order here is the order groups appear in the UI.
export const ELEMENT_TYPES = {
  start: { label: 'Başlangıç', category: 'element' },
  screens: { label: 'Ekran', category: 'element' },
  decisions: { label: 'Karar', category: 'element' },
  assignments: { label: 'Atama', category: 'element' },
  loops: { label: 'Döngü', category: 'element' },
  recordLookups: { label: 'Kayıt Getir', category: 'element' },
  recordCreates: { label: 'Kayıt Oluştur', category: 'element' },
  recordUpdates: { label: 'Kayıt Güncelle', category: 'element' },
  recordDeletes: { label: 'Kayıt Sil', category: 'element' },
  recordRollbacks: { label: 'Geri Al', category: 'element' },
  actionCalls: { label: 'Aksiyon', category: 'element' },
  apexPluginCalls: { label: 'Apex Eklentisi', category: 'element' },
  subflows: { label: 'Alt Flow', category: 'element' },
  waits: { label: 'Bekle', category: 'element' },
  collectionProcessors: { label: 'Koleksiyon İşlemi', category: 'element' },
  transforms: { label: 'Dönüştür', category: 'element' },
  customErrors: { label: 'Özel Hata', category: 'element' },
  orchestratedStages: { label: 'Orkestrasyon Aşaması', category: 'element' },
  steps: { label: 'Adım', category: 'element' },
  variables: { label: 'Değişken', category: 'resource' },
  constants: { label: 'Sabit', category: 'resource' },
  formulas: { label: 'Formül', category: 'resource' },
  textTemplates: { label: 'Metin Şablonu', category: 'resource' },
  choices: { label: 'Seçenek', category: 'resource' },
  dynamicChoiceSets: { label: 'Dinamik Seçenek Kümesi', category: 'resource' },
  stages: { label: 'Aşama', category: 'resource' },
};

export const PROP_LABELS = {
  name: 'API Adı',
  label: 'Etiket',
  description: 'Açıklama',
  connector: 'Bağlantı',
  defaultConnector: 'Varsayılan Bağlantı',
  defaultConnectorLabel: 'Varsayılan Yol Etiketi',
  faultConnector: 'Hata Bağlantısı',
  nextValueConnector: 'Sonraki Öğe Bağlantısı',
  noMoreValuesConnector: 'Döngü Sonu Bağlantısı',
  rules: 'Sonuçlar',
  conditions: 'Koşullar',
  conditionLogic: 'Koşul Mantığı',
  leftValueReference: 'Kaynak',
  operator: 'Operatör',
  rightValue: 'Değer',
  value: 'Değer',
  assignmentItems: 'Atamalar',
  assignToReference: 'Hedef Değişken',
  inputAssignments: 'Alan Atamaları',
  outputAssignments: 'Çıkış Atamaları',
  field: 'Alan',
  filters: 'Filtreler',
  filterLogic: 'Filtre Mantığı',
  object: 'Nesne',
  queriedFields: 'Getirilen Alanlar',
  inputReference: 'Giriş Kaydı',
  outputReference: 'Çıkış Değişkeni',
  inputParameters: 'Giriş Parametreleri',
  outputParameters: 'Çıkış Parametreleri',
  actionName: 'Aksiyon Adı',
  actionType: 'Aksiyon Tipi',
  flowName: 'Alt Flow',
  expression: 'Formül',
  dataType: 'Veri Tipi',
  objectType: 'Nesne Tipi',
  isCollection: 'Koleksiyon',
  isInput: 'Girdi',
  isOutput: 'Çıktı',
  text: 'Metin',
  fields: 'Alanlar',
  fieldText: 'Alan Metni',
  fieldType: 'Alan Tipi',
  isRequired: 'Zorunlu',
  collectionReference: 'Koleksiyon',
  iterationOrder: 'Döngü Sırası',
  scheduledPaths: 'Zamanlanmış Yollar',
  triggerType: 'Tetikleyici Tipi',
  recordTriggerType: 'Kayıt Tetikleme',
  processType: 'Flow Tipi',
  runInMode: 'Çalışma Modu',
  apiVersion: 'API Versiyonu',
  interviewLabel: 'Görüşme Etiketi',
  startElementReference: 'Başlangıç Elemanı',
  processMetadataValues: 'Süreç Metadatası',
  allowBack: 'Geri Butonu',
  allowFinish: 'Bitir Butonu',
  allowPause: 'Duraklat Butonu',
  showFooter: 'Alt Bilgi',
  showHeader: 'Üst Bilgi',
  getFirstRecordOnly: 'Sadece İlk Kayıt',
  storeOutputAutomatically: 'Çıktıyı Otomatik Sakla',
  doesRequireRecordChangedToMeetCriteria: 'Sadece Kriter Yeni Sağlandığında',
};

// Keys that only reflect the canvas position, not behaviour.
const LAYOUT_KEYS = new Set(['locationX', 'locationY']);
// Version state — shown in the header, not as a content change.
const IGNORED_TOP_LEVEL = new Set(['status']);
// Top-level arrays that are not flow elements.
const SETTINGS_ARRAYS = new Set(['processMetadataValues']);

// A FlowElementReferenceOrValue has exactly one of these populated.
const VALUE_KEYS = new Set([
  'stringValue', 'numberValue', 'booleanValue', 'elementReference', 'formulaExpression',
  'dateValue', 'dateTimeValue', 'timeValue', 'apexValue', 'sobjectValue', 'setupReference',
  'transformValueReference', 'valueMapName', 'complexValue',
]);

const ARRAY_ID_KEYS = ['name', 'field', 'assignToReference'];

export function normalize(value, opts = {}) {
  if (value === null || value === undefined || value === '') return undefined;
  if (Array.isArray(value)) {
    const arr = value.map((v) => normalize(v, opts)).filter((v) => v !== undefined);
    return arr.length ? arr : undefined;
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (opts.ignoreLayout && LAYOUT_KEYS.has(k)) continue;
      const n = normalize(v, opts);
      if (n !== undefined) out[k] = n;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return value;
}

export function isConnectorKey(key) {
  return key === 'connector' || /Connector$/.test(key);
}

// Collapse small wrapper objects into a single readable leaf value.
function asLeaf(obj) {
  const keys = Object.keys(obj);
  if (keys.length === 1 && VALUE_KEYS.has(keys[0])) {
    const v = obj[keys[0]];
    return keys[0] === 'elementReference' ? `{!${v}}` : v;
  }
  if ('targetReference' in obj && keys.every((k) => k === 'targetReference' || k === 'isGoTo')) {
    return obj.isGoTo ? `${obj.targetReference} (Go To)` : obj.targetReference;
  }
  return undefined;
}

function pickIdKey(arr) {
  for (const k of ARRAY_ID_KEYS) {
    if (!arr.every((x) => x && typeof x === 'object' && x[k] != null)) continue;
    if (new Set(arr.map((x) => x[k])).size === arr.length) return k;
  }
  return null;
}

function propLabel(key) {
  return PROP_LABELS[key] ?? key;
}

// Flattens a normalized value into Map<path, {path, label, value, connector}>.
export function flatten(value, out = new Map(), path = '', label = '', lastKey = '') {
  if (value === undefined) return out;
  const set = (v) => out.set(path, { path, label, value: v, connector: isConnectorKey(lastKey) });

  if (Array.isArray(value)) {
    if (value.every((v) => typeof v !== 'object')) return set(value.join(', ')), out;
    const idKey = pickIdKey(value);
    value.forEach((item, i) => {
      const id = idKey ? String(item[idKey]) : String(i + 1);
      const subPath = `${path}[${id}]`;
      const subLabel = `${label} › ${id}`;
      if (typeof item !== 'object') out.set(subPath, { path: subPath, label: subLabel, value: item, connector: false });
      else flatten(item, out, subPath, subLabel, lastKey);
    });
    return out;
  }
  if (typeof value === 'object') {
    const leaf = asLeaf(value);
    if (leaf !== undefined) return set(leaf), out;
    for (const [k, v] of Object.entries(value)) {
      flatten(v, out, path ? `${path}.${k}` : k, label ? `${label} › ${propLabel(k)}` : propLabel(k), k);
    }
    return out;
  }
  return set(value), out;
}

// Property-level changes between two normalized values.
export function diffValues(a, b) {
  const fa = flatten(a);
  const fb = flatten(b);
  const changes = [];
  for (const [path, nb] of fb) {
    const na = fa.get(path);
    if (!na) changes.push({ ...nb, before: undefined, after: nb.value, value: undefined });
    else if (na.value !== nb.value) changes.push({ ...nb, before: na.value, after: nb.value, value: undefined });
  }
  for (const [path, na] of fa) {
    if (!fb.has(path)) changes.push({ ...na, before: na.value, after: undefined, value: undefined });
  }
  return changes.map(({ value, ...c }) => c);
}

export function isElementArray(v) {
  return Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === 'object' && 'name' in x);
}

function collectTypes(a, b) {
  const types = Object.keys(ELEMENT_TYPES).filter((t) => t in a || t in b);
  const extra = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of extra) {
    if (key in ELEMENT_TYPES || SETTINGS_ARRAYS.has(key)) continue;
    if (isElementArray(a[key]) || isElementArray(b[key])) types.push(key);
  }
  return types;
}

function elementsByName(meta, type) {
  const v = meta[type];
  if (v === undefined) return new Map();
  if (type === 'start') return new Map([['Start', { name: 'Start', label: 'Başlangıç', ...v }]]);
  return new Map(v.map((el) => [el.name, el]));
}

function settingsOf(meta, types) {
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (!types.includes(k) && !IGNORED_TOP_LEVEL.has(k)) out[k] = v;
  }
  return out;
}

/**
 * Compare two Flow metadata objects.
 * @param {object} metaA older version metadata
 * @param {object} metaB newer version metadata
 * @param {{ignoreLayout?: boolean}} opts
 */
export function diffFlows(metaA, metaB, opts = {}) {
  const a = normalize(metaA, opts) ?? {};
  const b = normalize(metaB, opts) ?? {};
  const types = collectTypes(a, b);
  const groups = [];
  const summary = { added: 0, removed: 0, modified: 0, unchanged: 0 };

  const settingsChanges = diffValues(settingsOf(a, types), settingsOf(b, types));
  if (settingsChanges.length) {
    summary.modified++;
    groups.push({
      type: 'settings',
      label: CATEGORY_LABELS.settings,
      category: 'settings',
      items: [{ name: 'Flow', label: 'Flow özellikleri', status: 'modified', changes: settingsChanges }],
    });
  }

  for (const type of types) {
    const ea = elementsByName(a, type);
    const eb = elementsByName(b, type);
    const items = [];
    for (const name of new Set([...eb.keys(), ...ea.keys()])) {
      const before = ea.get(name);
      const after = eb.get(name);
      const changes = diffValues(before, after);
      if (!changes.length) {
        summary.unchanged++;
        continue;
      }
      const status = !before ? 'added' : !after ? 'removed' : 'modified';
      summary[status]++;
      items.push({ name, label: (after ?? before).label ?? name, status, changes });
    }
    if (items.length) {
      const meta = ELEMENT_TYPES[type] ?? { label: type, category: 'element' };
      groups.push({ type, label: meta.label, category: meta.category, items });
    }
  }

  return { groups, summary };
}
