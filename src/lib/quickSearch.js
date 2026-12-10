// Quick Setup search (command palette): Setup page catalogue, source loaders, ranking and URL
// builders. Pure: no DOM, no chrome.*. Loaders take a SalesforceClient-like object (GET-only:
// describeGlobal, query, toolingQuery, cached) so the same code runs in the app and, for the
// in-page palette, in the background worker.
import { fold, userSetupUrl } from '../content/panelData.js';
import { profileSetupUrl } from './users.js';
import { escapeSoql } from './sfApi.js';
import { t, tk, locale, getLang } from '../i18n/index.js';

// --- Normalisation --------------------------------------------------------------------------

const DIACRITICS = { ş: 's', ğ: 'g', ü: 'u', ö: 'o', ç: 'c', â: 'a', î: 'i', û: 'u', é: 'e', è: 'e' }; // i18n-ignore
/** Turkish-safe search key: fold() (I→i, ı→i) plus Turkish letters without dots/cedillas. */
export const norm = (s) => fold(s).replace(/[şğüöçâîûéè]/g, (c) => DIACRITICS[c]);

// --- URL builders -----------------------------------------------------------------------------

export const setupUrl = (node) => `/lightning/setup/${node}/home`;
/** A Classic detail page inside Lightning Setup, e.g. an Apex class or permission set by id. */
export const setupAddressUrl = (node, id) => `/lightning/setup/${node}/page?address=${encodeURIComponent(`/${id}`)}`;
export const objectPageUrl = (object, page = 'Details') => `/lightning/setup/ObjectManager/${encodeURIComponent(object)}/${page}/view`;
export const listViewUrl = (object) => `/lightning/o/${encodeURIComponent(object)}/list`;
/** FieldDefinition.DurableId is "Account.Name", "Account.00N…" or "01I….00N…"; the page wants the last part. */
export const fieldUrl = (object, durableId) => `/lightning/setup/ObjectManager/${encodeURIComponent(object)}/FieldsAndRelationships/${encodeURIComponent(String(durableId).split('.').pop())}/view`;
export const flowBuilderUrl = (versionId) => `/builder_platform_interaction/flowBuilder.app?flowId=${encodeURIComponent(versionId)}`;
const isSfId = (s) => /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(String(s ?? ''));

// --- Setup page catalogue -------------------------------------------------------------------
// [Lightning Setup node, English title, Turkish names/aliases (| separated), section]
export const SETUP_PAGES = [
  ['SetupOneHome', 'Setup Home', 'Kurulum ana sayfası|setup', tk('Genel')],
  ['ObjectManager', 'Object Manager', 'Nesne yöneticisi|nesneler|objects', tk('Nesneler')],
  ['SchemaBuilder', 'Schema Builder', 'Şema oluşturucu|şema', tk('Nesneler')],
  ['Picklists', 'Picklist Value Sets', 'Global seçim listeleri|global picklist|global value sets', tk('Nesneler')],
  ['ExternalObjects', 'External Objects', 'Harici nesneler', tk('Nesneler')],
  ['BigObjects', 'Big Objects', 'Büyük nesneler', tk('Nesneler')],
  ['EventObjects', 'Platform Events', 'Platform olayları|events', tk('Nesneler')],
  ['CdcObjectEnablement', 'Change Data Capture', 'Değişiklik veri yakalama|cdc', tk('Entegrasyon')],

  ['ManageUsers', 'Users', 'Kullanıcılar|kullanıcı', tk('Kullanıcılar')],
  ['EnhancedProfiles', 'Profiles', 'Profiller|profil', tk('Kullanıcılar')],
  ['PermSets', 'Permission Sets', 'İzin kümeleri|yetki setleri|permission set', tk('Kullanıcılar')],
  ['PermSetGroups', 'Permission Set Groups', 'İzin kümesi grupları|yetki grupları', tk('Kullanıcılar')],
  ['Roles', 'Roles', 'Roller|rol hiyerarşisi|role hierarchy', tk('Kullanıcılar')],
  ['PublicGroups', 'Public Groups', 'Genel gruplar|gruplar', tk('Kullanıcılar')],
  ['Queues', 'Queues', 'Kuyruklar', tk('Kullanıcılar')],
  ['UserManagementSettings', 'User Management Settings', 'Kullanıcı yönetimi ayarları', tk('Kullanıcılar')],
  ['CustomPermissions', 'Custom Permissions', 'Özel izinler', tk('Kullanıcılar')],
  ['LoginHistory', 'Login History', 'Giriş geçmişi|oturum açma geçmişi', tk('Kullanıcılar')],
  ['IdentityVerificationHistory', 'Identity Verification History', 'Kimlik doğrulama geçmişi', tk('Kullanıcılar')],

  ['SecurityEvents', 'View Setup Audit Trail', 'Setup denetim kaydı|audit trail|değişiklik geçmişi', tk('Güvenlik')],
  ['SecuritySharing', 'Sharing Settings', 'Paylaşım ayarları|owd|organization wide defaults|sharing rules', tk('Güvenlik')],
  ['SecuritySession', 'Session Settings', 'Oturum ayarları', tk('Güvenlik')],
  ['SessionManagementPage', 'Session Management', 'Oturum yönetimi|aktif oturumlar', tk('Güvenlik')],
  ['SecurityPolicies', 'Password Policies', 'Parola politikaları|şifre politikası', tk('Güvenlik')],
  ['NetworkAccess', 'Network Access', 'Ağ erişimi|trusted ip|güvenilir ip', tk('Güvenlik')],
  ['HealthCheck', 'Health Check', 'Güvenlik sağlık kontrolü', tk('Güvenlik')],
  ['SecurityRemoteProxy', 'Remote Site Settings', 'Uzak site ayarları|remote site', tk('Güvenlik')],
  ['CorsWhitelistEntries', 'CORS', 'Cors izin listesi|cors allowlist', tk('Güvenlik')],
  ['SecurityCspTrustedSite', 'Trusted URLs', 'Güvenilir url|csp trusted sites', tk('Güvenlik')],
  ['NamedCredential', 'Named Credentials', 'Adlandırılmış kimlik bilgileri|external credentials', tk('Güvenlik')],
  ['AuthProviders', 'Auth. Providers', 'Kimlik sağlayıcılar|auth provider', tk('Güvenlik')],
  ['SingleSignOn', 'Single Sign-On Settings', 'Tek oturum açma|sso|saml', tk('Güvenlik')],
  ['CertificatesAndKeysManagement', 'Certificate and Key Management', 'Sertifikalar|anahtarlar|certificates', tk('Güvenlik')],
  ['FieldAccessibility', 'Field Accessibility', 'Alan erişilebilirliği|fls', tk('Güvenlik')],
  ['OrgDomain', 'My Domain', 'Alan adım|domain', tk('Şirket')],

  ['CompanyProfileInfo', 'Company Information', 'Şirket bilgileri|org bilgisi|org id|lisanslar', tk('Şirket')],
  ['BusinessHours', 'Business Hours', 'Çalışma saatleri|mesai saatleri', tk('Şirket')],
  ['Holidays', 'Holidays', 'Tatiller', tk('Şirket')],
  ['ForecastFiscalYear', 'Fiscal Year', 'Mali yıl', tk('Şirket')],
  ['CompanyCurrency', 'Manage Currencies', 'Para birimleri|döviz', tk('Şirket')],
  ['LanguageSettings', 'Language Settings', 'Dil ayarları', tk('Şirket')],
  ['LabelWorkbenchSetup', 'Translation Settings', 'Çeviri ayarları|translation workbench', tk('Şirket')],
  ['LabelWorkbenchTranslate', 'Translate', 'Çevir|çeviriler', tk('Şirket')],
  ['CompanyResourceDisk', 'Storage Usage', 'Depolama kullanımı|disk|storage', tk('Şirket')],
  ['ReleaseUpdates', 'Release Updates', 'Sürüm güncellemeleri|critical updates', tk('Şirket')],

  ['Flows', 'Flows', 'Flow\'lar|akışlar|flow', tk('Otomasyon')],
  ['Pausedflows', 'Paused and Failed Flow Interviews', 'Duraklatılmış flowlar|paused flows|bekleyen flow|failed flow interviews', tk('Otomasyon')],
  ['WorkflowSettings', 'Process Automation Settings', 'Süreç otomasyonu ayarları|flow ayarları', tk('Otomasyon')],
  ['ProcessAutomation', 'Process Builder', 'Süreç oluşturucu', tk('Otomasyon')],
  ['WorkflowRules', 'Workflow Rules', 'İş akışı kuralları|workflow', tk('Otomasyon')],
  ['ApprovalProcesses', 'Approval Processes', 'Onay süreçleri|onay', tk('Otomasyon')],
  ['WorkflowEmails', 'Email Alerts', 'E-posta uyarıları|email alert', tk('Otomasyon')],
  ['WorkflowFieldUpdates', 'Field Updates', 'Alan güncellemeleri', tk('Otomasyon')],
  ['WorkflowOutboundMessaging', 'Outbound Messages', 'Giden mesajlar|outbound message', tk('Otomasyon')],
  ['WorkflowTasks', 'Workflow Tasks', 'İş akışı görevleri', tk('Otomasyon')],
  ['CustomNotifications', 'Custom Notifications', 'Özel bildirimler', tk('Otomasyon')],
  ['DuplicateRules', 'Duplicate Rules', 'Mükerrer kuralları|yinelenen kayıt kuralları|duplicate', tk('Veri')],
  ['MatchingRules', 'Matching Rules', 'Eşleştirme kuralları', tk('Veri')],

  ['ApexClasses', 'Apex Classes', 'Apex sınıfları|class', tk('Geliştirme')],
  ['ApexTriggers', 'Apex Triggers', 'Apex tetikleyicileri|trigger', tk('Geliştirme')],
  ['ApexTestQueue', 'Apex Test Execution', 'Apex test çalıştırma|testler', tk('Geliştirme')],
  ['ApexFlexQueue', 'Apex Flex Queue', 'Flex kuyruğu', tk('Geliştirme')],
  ['AsyncApexJobs', 'Apex Jobs', 'Apex işleri|batch|async', tk('İzleme')],
  ['ApexExceptionEmail', 'Apex Exception Email', 'Apex hata e-postası', tk('Geliştirme')],
  ['ApexPages', 'Visualforce Pages', 'Visualforce sayfaları|vf', tk('Geliştirme')],
  ['ApexComponents', 'Visualforce Components', 'Visualforce bileşenleri', tk('Geliştirme')],
  ['LightningComponentBundles', 'Lightning Components', 'Lightning bileşenleri|lwc|aura', tk('Geliştirme')],
  ['StaticResources', 'Static Resources', 'Statik kaynaklar', tk('Geliştirme')],
  ['CustomMetadata', 'Custom Metadata Types', 'Özel metadata türleri|cmdt|mdt', tk('Geliştirme')],
  ['CustomSettings', 'Custom Settings', 'Özel ayarlar', tk('Geliştirme')],
  ['ExternalStrings', 'Custom Labels', 'Özel etiketler|label|etiketler', tk('Geliştirme')],
  ['PlatformCache', 'Platform Cache', 'Platform önbelleği|cache', tk('Geliştirme')],
  ['EmailToApexFunction', 'Email Services', 'E-posta servisleri', tk('Geliştirme')],
  ['CustomTabs', 'Tabs', 'Sekmeler|custom tabs', tk('Kullanıcı arayüzü')],
  ['ExternalServices', 'External Services', 'Harici servisler', tk('Entegrasyon')],
  ['ExternalDataSource', 'External Data Sources', 'Harici veri kaynakları', tk('Entegrasyon')],
  ['ConnectedApplication', 'Connected Apps OAuth Usage', 'Bağlı uygulamalar|connected apps', tk('Entegrasyon')],
  ['NavigationMenus', 'App Manager', 'Uygulama yöneticisi|uygulamalar|apps|lightning app', tk('Kullanıcı arayüzü')],
  ['WebServices', 'API', 'Api|wsdl|api istemcileri', tk('Entegrasyon')],

  ['FlexiPageList', 'Lightning App Builder', 'Lightning sayfaları|uygulama oluşturucu|flexipage|record page', tk('Kullanıcı arayüzü')],
  ['GlobalActions', 'Global Actions', 'Genel eylemler|quick actions', tk('Kullanıcı arayüzü')],
  ['GlobalPublisherLayouts', 'Publisher Layouts', 'Yayıncı düzenleri', tk('Kullanıcı arayüzü')],
  ['ThemingAndBranding', 'Themes and Branding', 'Temalar ve marka', tk('Kullanıcı arayüzü')],
  ['UserInterfaceUI', 'User Interface', 'Kullanıcı arayüzü ayarları', tk('Kullanıcı arayüzü')],
  ['PathAssistantSetupHome', 'Path Settings', 'Yol ayarları|path', tk('Kullanıcı arayüzü')],
  ['AddressCleanerOverview', 'State and Country/Territory Picklists', 'Ülke ve eyalet seçim listeleri', tk('Kullanıcı arayüzü')],

  ['CommunicationTemplatesEmail', 'Classic Email Templates', 'E-posta şablonları|email templates|klasik şablon', tk('E-posta')],
  ['CommunicationTemplatesLetterheads', 'Classic Letterheads', 'Antetler|letterhead', tk('E-posta')],
  ['OrgEmailSettings', 'Deliverability', 'E-posta teslim edilebilirliği|deliverability|email access', tk('E-posta')],
  ['OrgWideEmailAddresses', 'Organization-Wide Addresses', 'Kuruluş geneli e-posta adresleri|org wide email', tk('E-posta')],
  ['EmailLogFiles', 'Email Log Files', 'E-posta log dosyaları', tk('E-posta')],

  ['DeployStatus', 'Deployment Status', 'Dağıtım durumu|deploy|deployment', tk('Dağıtım')],
  ['OutboundChangeSet', 'Outbound Change Sets', 'Giden change set|outbound changesets|değişiklik kümeleri', tk('Dağıtım')],
  ['InboundChangeSet', 'Inbound Change Sets', 'Gelen change set|inbound changesets', tk('Dağıtım')],
  ['DeploymentSettings', 'Deployment Settings', 'Dağıtım ayarları', tk('Dağıtım')],
  ['DataManagementCreateTestInstance', 'Sandboxes', 'Sandboxlar|sandbox', tk('Dağıtım')],
  ['ImportedPackage', 'Installed Packages', 'Yüklü paketler|managed package', tk('Dağıtım')],
  ['Package', 'Package Manager', 'Paketler', tk('Dağıtım')],

  ['ApexDebugLogs', 'Debug Logs', 'Hata ayıklama logları|debug log|trace flag', tk('İzleme')],
  ['ScheduledJobs', 'Scheduled Jobs', 'Zamanlanmış işler|cron', tk('İzleme')],
  ['BulkDataLoadJobs', 'Bulk Data Load Jobs', 'Toplu veri yükleme işleri|bulk api', tk('İzleme')],
  ['DataManagementExport', 'Data Export', 'Veri dışa aktarma|yedek|export', tk('Veri')],
  ['DataManagementDataImporter', 'Data Import Wizard', 'Veri içe aktarma sihirbazı|import', tk('Veri')],
  ['DataManagementDelete', 'Mass Delete Records', 'Toplu kayıt silme', tk('Veri')],
];

// Object Manager sub-pages: [page key, English, Turkish/aliases]. Titles stay English (Salesforce's own
// names); the Turkish aliases are search keys in every language, not display text.
export const OBJECT_PAGES = [
  ['Details', 'Details', 'Ayrıntılar|detay|nesne'], // i18n-ignore
  ['FieldsAndRelationships', 'Fields & Relationships', 'Alanlar ve ilişkiler|alanlar|fields'], // i18n-ignore
  ['PageLayouts', 'Page Layouts', 'Sayfa düzenleri|layout'], // i18n-ignore
  ['LightningPages', 'Lightning Record Pages', 'Lightning kayıt sayfaları|flexipage|record page'], // i18n-ignore
  ['RecordTypes', 'Record Types', 'Kayıt tipleri|kayıt türleri'], // i18n-ignore
  ['ValidationRules', 'Validation Rules', 'Doğrulama kuralları|validation'], // i18n-ignore
  ['ApexTriggers', 'Triggers', 'Tetikleyiciler|trigger'],
  ['ButtonsLinksActions', 'Buttons, Links, and Actions', 'Butonlar linkler eylemler|buttons|actions'],
  ['CompactLayouts', 'Compact Layouts', 'Kompakt düzenler'], // i18n-ignore
  ['FieldSets', 'Field Sets', 'Alan kümeleri'], // i18n-ignore
  ['SearchLayouts', 'Search Layouts', 'Arama düzenleri'], // i18n-ignore
  ['FlowTriggers', 'Flow Triggers', 'Flow tetikleyicileri|record-triggered flows'],
];

// SF Toolkit modules (in-page palette can't import the app; the app passes its live titles).
export const TOOLKIT_MODULES = [
  ['query', tk('Veri Sorgula'), 'query', 'soql|sorgu|query|tooling'],
  ['record', tk('Kayıt Detayı'), 'record', 'kayıt|record|alanlar'],
  ['similar', tk('Benzer Kayıtlar'), 'copy', 'duplicate|kopya|mükerrer|dedupe|benzer'],
  ['emailPreview', tk('E-posta Şablonu Önizleme'), 'mail', 'email template|merge field|şablon önizle|birleştirme alanı'],
  ['dataImport', tk('Veri Yükle'), 'upload', 'import|csv|excel|insert|update|upsert|delete'],
  ['flows', tk('Flow\'lar'), 'flow', 'flow listesi'],
  ['flowCleanup', tk('Flow Bakımı'), 'broom', 'eski versiyon sil|aktif pasif'],
  ['flowErrors', tk('Flow Hataları'), 'alert', 'flow error|paused|failed interviews'],
  ['formulas', tk('Formüller'), 'fx', 'validation rule|formula field|formül'],
  ['automation', tk('Neler Çalışır?'), 'bolt', 'automation|order of execution|çalışma sırası|trigger'],
  ['whereUsed', tk('Nerede Kullanılıyor'), 'link', 'where used|bağımlılık|dependency'],
  ['unused', tk('Kullanılmayan Metadata'), 'filter', 'unused|kullanılmayan alan'],
  ['fieldFill', tk('Alan Doluluk Oranı'), 'gauge', 'field fill rate|field usage|alan doluluk|boş alan|veri kalitesi'],
  ['access', tk('Erişim Analizi'), 'shield', 'access|neden göremiyor|sharing'],
  ['permRisk', tk('Yetki Riski'), 'shield', 'modify all data|view all data|riskli yetki|admin yetkisi|permission risk'],
  ['perms', tk('Yetki Karşılaştırma'), 'shield', 'permission compare|profil karşılaştır'],
  ['orgCompare', tk('Org Karşılaştırma'), 'compare', 'org compare|fark'],
  ['hardcodedIds', tk('Sabit Id Taraması'), 'search', 'hardcoded id|sabit id|gömülü id|record type id'],
  ['deployCheck', tk('Deploy Öncesi Kontrol'), 'shield', 'deploy check|change set kontrol|validate|eksik bağımlılık|package.xml|taşıma'],
  ['snapshots', tk('Org Fotoğrafı'), 'camera', 'snapshot|metadata fotoğrafı|sandbox sapması|drift'],
  ['limits', tk('Org Limitleri'), 'gauge', 'limits|limit'],
  ['users', tk('Kullanıcılar (SF Toolkit)'), 'user', 'login as|kullanıcı olarak giriş'],
  ['userImpact', tk('Kullanıcı Pasifleştirme Etkisi'), 'user', 'deactivate user|pasif yap|kullanıcı devre dışı|ayrılan çalışan'],
  ['permAssign', tk('Yetki Atama'), 'key', 'permission set assign|toplu atama'],
  ['auditTrail', tk('Audit Trail'), 'clock', 'setup audit trail|kim değiştirdi'],
  ['health', tk('Org Sağlığı'), 'heart', 'health|depolama|sertifika'],
  ['refreshCheck', tk('Sandbox Refresh Kontrolü'), 'swap', 'sandbox refresh|named credential|remote site|.invalid|maskeleme'],
  ['jobs', tk('Zamanlanmış İşler'), 'calendar', 'scheduled jobs|batch|cron'],
  ['logs', tk('Debug Loglar'), 'bug', 'debug log|apex log|trace flag'],
  ['errorFinder', tk('Hata Çözücü'), 'search', 'error message|hata mesajı|validation hatası|nereden geliyor|exception'],
  ['apiVersions', tk('API Sürümü Denetimi'), 'code', 'api version|api sürümü|eski sürüm|retirement'],
  ['coverage', tk('Test Kapsamı'), 'check', 'code coverage|test coverage|kod kapsamı|apex test'],
  ['api', tk('REST Explorer'), 'code', 'rest api|explorer'],
];

// Source filters (Tab cycles them). 'objects' includes Object Manager sub-pages and fields.
export const FILTERS = [
  ['all', tk('Tümü')],
  ['setup', tk('Setup')],
  ['objects', tk('Nesneler')],
  ['flows', tk('Flow')],
  ['code', tk('Apex')],
  ['security', tk('Profil · Yetki')],
  ['users', tk('Kullanıcılar')],
  ['labels', tk('Etiket · CMDT')],
  ['toolkit', tk('SF Toolkit')],
];

const SOURCE_WEIGHT = { setup: 12, toolkit: 6, objects: 6, objectPage: 4, objectTool: 2, fields: 3, flows: 3, code: 2, security: 2, users: 1, labels: 0 };

// --- Item builders --------------------------------------------------------------------------
// Item: { id, source, filter, title, subtitle, icon, keys[], url? | route+params?, alt?, drill? }

const split = (s) => String(s ?? '').split('|').filter(Boolean);

export function setupItems() {
  return SETUP_PAGES.map(([node, title, tr, section]) => {
    const aliases = split(tr);
    // The Turkish name helps Turkish users; aliases stay searchable in every language.
    const shown = getLang() === 'tr' ? aliases[0] : null;
    return {
      id: `setup:${node}`, source: 'setup', filter: 'setup', icon: 'home',
      title, subtitle: `Setup · ${t(section)}${shown ? ` · ${shown}` : ''}`,
      keys: [title, ...aliases, node], url: setupUrl(node),
    };
  });
}

/** @param {Array<{id,title,icon,description?}>} [live] the app's MODULES, to use current titles. */
export function moduleItems(live) {
  const byId = new Map((live ?? []).map((m) => [m.id, m]));
  return TOOLKIT_MODULES.filter(([id]) => !live || byId.has(id)).map(([id, title, ic, aliases]) => {
    const m = byId.get(id);
    // Module titles/descriptions are Turkish source keys; show them translated, keep the Turkish
    // ones searchable so muscle memory works in either language.
    const raw = m?.title ?? title;
    return {
      id: `toolkit:${id}`, source: 'toolkit', filter: 'toolkit', icon: m?.icon ?? ic,
      title: t(raw), subtitle: m?.description ? `SF Toolkit · ${t(m.description)}` : t('SF Toolkit modülü'),
      keys: [t(raw), raw, title, ...split(aliases), id], route: id, params: {},
    };
  });
}

export function normalizeObjects(sobjects) {
  return (sobjects ?? [])
    .filter((o) => o.queryable && (o.layoutable || o.custom) && !/__(mdt|Share|History|Feed|ChangeEvent|e)$|(Share|History|Feed|ChangeEvent)$/.test(o.name))
    .map((o) => ({ name: o.name, label: o.label, keyPrefix: o.keyPrefix ?? null, custom: Boolean(o.custom) }));
}

export function objectItems(objects) {
  return objects.map((o) => ({
    id: `object:${o.name}`, source: 'objects', filter: 'objects', icon: 'columns',
    title: o.label, subtitle: `${t('Nesne')} · ${o.name}${o.keyPrefix ? ` · ${o.keyPrefix}` : ''}`,
    keys: [o.label, o.name, o.keyPrefix].filter(Boolean),
    url: objectPageUrl(o.name), drill: o.name,
    alt: { label: t('Kayıt listesi'), url: listViewUrl(o.name) },
  }));
}

/** Object Manager pages, list view and toolkit tools for one object (drill-in / "Account val"). */
export function objectSubItems(o) {
  const base = { source: 'objectPage', filter: 'objects', parent: o.label };
  return [
    ...OBJECT_PAGES.map(([page, title, tr]) => ({
      ...base, id: `objpage:${o.name}:${page}`, icon: page === 'Details' ? 'columns' : 'external',
      title: `${o.label} › ${title}`, subtitle: `Object Manager · ${o.name}`,
      keys: [title, ...split(tr), page], parentKeys: [o.label, o.name], url: objectPageUrl(o.name, page),
    })),
    { ...base, id: `objpage:${o.name}:list`, icon: 'columns', title: `${o.label} › ${t('Kayıtlar')}`, subtitle: `${t('Liste görünümü')} · ${o.name}`,
      keys: [t('Kayıtlar'), 'Kayıtlar', 'list view', 'records', 'liste'], parentKeys: [o.label, o.name], url: listViewUrl(o.name) },
    { ...base, source: 'objectTool', id: `objtool:${o.name}:query`, icon: 'query', title: `${o.label} › ${t('Sorgula')}`, subtitle: `SF Toolkit · ${t('Veri Sorgula')}`,
      keys: [t('Sorgula'), 'Sorgula', 'soql', 'query'], parentKeys: [o.label, o.name], route: 'query', params: { q: `SELECT Id FROM ${o.name} ORDER BY LastModifiedDate DESC LIMIT 50` } },
    { ...base, source: 'objectTool', id: `objtool:${o.name}:formulas`, icon: 'fx', title: `${o.label} › ${t('Formüller')}`, subtitle: `SF Toolkit · ${t('validation rule ve formül alanları')}`,
      keys: [t('Formüller'), 'Formüller', 'formula', 'validation'], parentKeys: [o.label, o.name], route: 'formulas', params: { obj: o.name } },
    { ...base, source: 'objectTool', id: `objtool:${o.name}:automation`, icon: 'bolt', title: `${o.label} › ${t('Neler Çalışır?')}`, subtitle: `SF Toolkit · ${t('otomasyon sırası')}`,
      keys: [t('Neler Çalışır?'), 'Neler çalışır', 'automation', 'otomasyon'], parentKeys: [o.label, o.name], route: 'automation', params: { obj: o.name } },
  ];
}

export function fieldItems(o, fields) {
  return (fields ?? []).map((f) => ({
    id: `field:${o.name}.${f.QualifiedApiName}`, source: 'fields', filter: 'objects', icon: 'record',
    title: `${o.label} › ${f.Label}`, subtitle: `${t('Alan')} · ${o.name}.${f.QualifiedApiName}${f.DataType ? ` · ${f.DataType}` : ''}`,
    keys: [f.Label, f.QualifiedApiName], parentKeys: [o.label, o.name],
    url: fieldUrl(o.name, f.DurableId ?? f.QualifiedApiName),
  }));
}

export function flowItems(rows) {
  return (rows ?? []).map((f) => {
    const editable = isSfId(f.LatestVersionId) && f.ProcessType !== 'Workflow';
    const name = f.NamespacePrefix ? `${f.NamespacePrefix}__${f.ApiName}` : f.ApiName;
    return {
      id: `flow:${f.DurableId}`, source: 'flows', filter: 'flows', icon: 'flow',
      title: f.Label, subtitle: `Flow · ${name}${f.ProcessType ? ` · ${f.ProcessType}` : ''}${f.IsActive ? '' : ` · ${t('pasif')}`}`,
      keys: [f.Label, f.ApiName, name],
      url: editable ? flowBuilderUrl(f.LatestVersionId) : setupUrl(f.ProcessType === 'Workflow' ? 'ProcessAutomation' : 'Flows'),
      alt: isSfId(f.DurableId) ? { label: t('SF Toolkit\'te versiyonlar'), route: 'flowDiff', params: { id: f.DurableId } } : null,
    };
  });
}

export function apexItems(classes, triggers) {
  return [
    ...(classes ?? []).map((c) => {
      const name = c.NamespacePrefix ? `${c.NamespacePrefix}.${c.Name}` : c.Name;
      return { id: `apex:${c.Id}`, source: 'code', filter: 'code', icon: 'code', title: name, subtitle: 'Apex Class',
        keys: [c.Name, name], url: setupAddressUrl('ApexClasses', c.Id) };
    }),
    ...(triggers ?? []).map((t) => ({
      id: `trigger:${t.Id}`, source: 'code', filter: 'code', icon: 'bolt', title: t.Name, subtitle: `Apex Trigger · ${t.TableEnumOrId ?? ''}`,
      keys: [t.Name, t.TableEnumOrId], url: setupAddressUrl('ApexTriggers', t.Id),
    })),
  ];
}

export function securityItems(profiles, permsets, groups) {
  return [
    ...(profiles ?? []).map((p) => ({ id: `profile:${p.Id}`, source: 'security', filter: 'security', icon: 'user', title: p.Name,
      subtitle: `${t('Profil')}${p.UserLicense?.Name ? ` · ${p.UserLicense.Name}` : ''}`, keys: [p.Name, 'profil', 'profile'], url: profileSetupUrl(p.Id) })),
    ...(permsets ?? []).map((p) => ({ id: `permset:${p.Id}`, source: 'security', filter: 'security', icon: 'key', title: p.Label,
      subtitle: `Permission Set · ${p.NamespacePrefix ? `${p.NamespacePrefix}__` : ''}${p.Name}`, keys: [p.Label, p.Name], url: setupAddressUrl('PermSets', p.Id) })),
    ...(groups ?? []).map((g) => ({ id: `psg:${g.Id}`, source: 'security', filter: 'security', icon: 'key', title: g.MasterLabel,
      subtitle: `Permission Set Group · ${g.DeveloperName}`, keys: [g.MasterLabel, g.DeveloperName], url: setupAddressUrl('PermSetGroups', g.Id) })),
  ];
}

export function userItems(users) {
  return (users ?? []).map((u) => ({
    id: `user:${u.Id}`, source: 'users', filter: 'users', icon: 'user', title: u.Name,
    subtitle: `${t('Kullanıcı')} · ${u.Username}${u.Profile?.Name ? ` · ${u.Profile.Name}` : ''}${u.IsActive === false ? ` · ${t('pasif')}` : ''}`,
    keys: [u.Name, u.Username, u.Email].filter(Boolean), url: userSetupUrl(u.Id),
  }));
}

export function labelItems(labels, cmdts) {
  return [
    ...(labels ?? []).map((l) => ({ id: `label:${l.Id}`, source: 'labels', filter: 'labels', icon: 'mail', title: l.Name,
      subtitle: `Custom Label · ${String(l.Value ?? '').slice(0, 80)}`, keys: [l.Name, l.MasterLabel, l.Value].filter(Boolean),
      url: setupAddressUrl('ExternalStrings', l.Id) })),
    ...(cmdts ?? []).map((cm) => ({ id: `cmdt:${cm.QualifiedApiName}`, source: 'labels', filter: 'labels', icon: 'columns', title: cm.Label,
      subtitle: `Custom Metadata Type · ${cm.QualifiedApiName}`, keys: [cm.Label, cm.QualifiedApiName],
      url: setupAddressUrl('CustomMetadata', cm.DurableId),
      alt: cm.KeyPrefix ? { label: t('Kayıtları yönet'), url: setupAddressUrl('CustomMetadata', cm.KeyPrefix) } : null })),
  ];
}

// --- Loaders (GET-only, run in the app or the background worker) ---------------------------

export const SOURCE_NAMES = ['objects', 'flows', 'code', 'security', 'labels', 'fields', 'users'];
const cached = (client, key, fn) => (client.cached ? client.cached(`qs:${key}`, fn) : fn());

/**
 * Raw data for one source. `arg` is the object API name for 'fields' and the search term for
 * 'users' (users are searched server-side; orgs can have thousands).
 */
export async function loadSource(client, name, arg) {
  switch (name) {
    case 'objects':
      return normalizeObjects(await client.describeGlobal());
    case 'flows':
      return cached(client, 'flows', () => client.query('SELECT ApiName, Label, DurableId, LatestVersionId, ProcessType, IsActive, NamespacePrefix FROM FlowDefinitionView ORDER BY Label LIMIT 2000'));
    case 'code':
      return cached(client, 'code', async () => {
        const [classes, triggers] = await Promise.all([
          client.query('SELECT Id, Name, NamespacePrefix FROM ApexClass ORDER BY Name LIMIT 5000'),
          client.query('SELECT Id, Name, TableEnumOrId FROM ApexTrigger ORDER BY Name LIMIT 2000'),
        ]);
        return { classes, triggers };
      });
    case 'security':
      return cached(client, 'security', async () => {
        const [profiles, permsets, groups] = await Promise.all([
          client.query('SELECT Id, Name, UserLicense.Name FROM Profile ORDER BY Name LIMIT 2000'),
          client.query('SELECT Id, Name, Label, NamespacePrefix FROM PermissionSet WHERE IsOwnedByProfile = false AND PermissionSetGroupId = null ORDER BY Label LIMIT 3000'),
          client.query('SELECT Id, DeveloperName, MasterLabel FROM PermissionSetGroup ORDER BY MasterLabel LIMIT 1000').catch(() => []),
        ]);
        return { profiles, permsets, groups };
      });
    case 'labels':
      return cached(client, 'labels', async () => {
        const [labels, cmdts] = await Promise.all([
          client.toolingQuery('SELECT Id, Name, MasterLabel, Value, NamespacePrefix FROM ExternalString ORDER BY Name LIMIT 5000').catch(() => []),
          client.query("SELECT DurableId, QualifiedApiName, Label, KeyPrefix FROM EntityDefinition WHERE QualifiedApiName LIKE '%__mdt' ORDER BY Label LIMIT 1000").catch(() => []),
        ]);
        return { labels, cmdts };
      });
    case 'fields': {
      const obj = String(arg ?? '');
      if (!/^\w+$/.test(obj)) throw new Error(t('Geçersiz nesne adı'));
      return cached(client, `fields:${obj}`, () => client.query(`SELECT QualifiedApiName, Label, DataType, DurableId FROM FieldDefinition
        WHERE EntityDefinition.QualifiedApiName = '${escapeSoql(obj)}' ORDER BY Label LIMIT 2000`));
    }
    case 'users': {
      const term = String(arg ?? '').trim();
      if (term.length < 2) return [];
      const like = escapeSoql(term).replace(/[%_]/g, '\\$&');
      return client.query(`SELECT Id, Name, Username, Email, IsActive, Profile.Name FROM User
        WHERE Name LIKE '%${like}%' OR Username LIKE '%${like}%' OR Email LIKE '%${like}%' ORDER BY IsActive DESC, Name LIMIT 12`);
    }
    default:
      throw new Error(t('Bilinmeyen kaynak: {name}', { name }));
  }
}

/** Source data → palette items. */
export function itemsFor(name, data, arg) {
  switch (name) {
    case 'objects': return objectItems(data);
    case 'flows': return flowItems(data);
    case 'code': return apexItems(data?.classes, data?.triggers);
    case 'security': return securityItems(data?.profiles, data?.permsets, data?.groups);
    case 'labels': return labelItems(data?.labels, data?.cmdts);
    case 'users': return userItems(data);
    case 'fields': return fieldItems(arg, data);
    default: return [];
  }
}

// --- Query parsing & ranking ----------------------------------------------------------------

/** "Account.Na" → { object: 'Account', rest: 'Na' }; anything else → { object: null, rest: q }. */
export function parseQuery(q) {
  const m = String(q ?? '').match(/^\s*([A-Za-z][\w]*)\.(.*)$/);
  return m ? { object: m[1], rest: m[2].trim() } : { object: null, rest: String(q ?? '').trim() };
}

/** Finds the object a "X." prefix names: API name first, then label (Turkish-safe). */
export function findObject(objects, name) {
  const n = norm(name);
  return objects.find((o) => norm(o.name) === n) ?? objects.find((o) => norm(o.label).replace(/\s+/g, '') === n) ?? null;
}

const WORD_START = /[\s_.\-/›·()]/;
/** Score of one query token against one key: exact 100, prefix 80, word start 60, acronym 45, substring 25. */
export function tokenScore(key, token) {
  const k = norm(key);
  if (!k || !token) return 0;
  if (k === token) return 100;
  if (k.startsWith(token)) return 80;
  let i = k.indexOf(token);
  while (i > 0) {
    if (WORD_START.test(k[i - 1]) || isCamelBoundary(key, i)) return 60;
    i = k.indexOf(token, i + 1);
  }
  if (token.length >= 2 && acronym(key).startsWith(token)) return 45;
  return k.includes(token) ? 25 : 0;
}
function isCamelBoundary(raw, i) {
  const s = String(raw);
  return s.length === norm(s).length && /[a-z0-9]/.test(s[i - 1]) && /[A-Z]/.test(s[i]);
}
const acronym = (s) => norm(String(s).replace(/([a-z])([A-Z])/g, '$1 $2')).split(/[^a-z0-9]+/).filter(Boolean).map((w) => w[0]).join('');

/**
 * Score of an item for a query (0 = no match). Every token must match one of the item's keys or,
 * for sub-items, its parent (so "account val" finds "Account › Validation Rules").
 */
export function scoreItem(item, tokens, recentRank = -1) {
  if (!tokens.length) return 0;
  let total = 0;
  let ownHit = false;
  for (const t of tokens) {
    let best = 0;
    // The title (first key) counts fully, aliases slightly less: "val" → Validation Rules before Formüller.
    item.keys.forEach((k, i) => { best = Math.max(best, tokenScore(k, t) * (i ? 0.95 : 1)); });
    if (best) ownHit = true;
    let parent = 0;
    for (const k of item.parentKeys ?? []) parent = Math.max(parent, tokenScore(k, t));
    best = Math.max(best, parent * 0.9);
    if (!best) return 0;
    total += best;
  }
  if (item.parentKeys && !ownHit && tokens.length === 1) total *= 0.5; // "account" alone: the object first
  total += SOURCE_WEIGHT[item.source] ?? 0;
  if (recentRank >= 0) total += Math.max(20, 50 - recentRank * 3);
  return total - Math.min(12, String(item.title).length / 6);
}

/** Ranked items for a query. `recent` = item ids, most recent first. */
export function rank(items, query, { recent = [], limit = 60, filter = 'all' } = {}) {
  const tokens = norm(query).split(/\s+/).filter(Boolean);
  const recentIdx = new Map(recent.map((id, i) => [id, i]));
  const pool = filter === 'all' ? items : items.filter((it) => it.filter === filter);
  if (!tokens.length) {
    return pool.filter((it) => recentIdx.has(it.id)).sort((a, b) => recentIdx.get(a.id) - recentIdx.get(b.id)).slice(0, limit);
  }
  const out = [];
  for (const it of pool) {
    const s = scoreItem(it, tokens, recentIdx.get(it.id) ?? -1);
    if (s > 0) out.push([s, it]);
  }
  out.sort((a, b) => b[0] - a[0] || String(a[1].title).localeCompare(String(b[1].title), locale()));
  return out.slice(0, limit).map(([, it]) => it);
}

// --- Recent selections ----------------------------------------------------------------------

/** Slim, storable copy of an item (no keys), newest first, unique by id. */
export function pushRecent(list, item, max = 20) {
  const slim = { id: item.id, source: item.source, filter: item.filter, title: item.title, subtitle: item.subtitle, icon: item.icon,
    url: item.url, route: item.route, params: item.params, alt: item.alt ?? null, drill: item.drill, keys: item.keys, parentKeys: item.parentKeys };
  return [slim, ...(list ?? []).filter((r) => r.id !== item.id)].slice(0, max);
}

export const recentKey = (orgKey) => `sf-toolkit:qs-recent:${orgKey}`;
