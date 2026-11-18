# SF Toolkit — Chrome Eklentisi (MV3)

Salesforce Inspector benzeri, **salt-okunur** kişisel araç seti. Build adımı yok; vanilla ES modules. UI Türkçe ve kullanıcı için önemli: her UI değişikliğini ekran görüntüsüyle doğrula.

## Yapı
- `src/app.html` + `src/app.js` — uygulama kabuğu: sol menü, org seçici (tüm `sid` oturumları), hash router (`#/modul?param`).
- `src/modules/*.js` — her modül `{ id, title, icon, description, mount(el, ctx) }` döndürür; `mount` temizleme fonksiyonu döndürebilir. `ctx`: `client`, `params`, `navigate`, `setParams`, `clientFor(apiHost)`, `loadOrgs()`.
- `src/lib/` — saf mantık (chrome.* yok, Node'da test edilir): `flowDiff`, `flowGraph`, `textDiff`, `records`, `permissions`, `orgCompare`, `changeSet`. `sfApi.js` istemci (yalnızca GET) + oturum bulma.
- `src/ui/` — `dom.js` (`h()` — her zaman textContent), `components.js` (buton, combobox, drawer, toast, env rozeti…), `table.js` (sıralanabilir tablo), `diagram.js` (SVG flow diyagramı), `icons.js`, `theme.css` (tokenlar, koyu tema), `app.css`.
- `src/content.js` — yalnızca `src/content/panel.js`'i dinamik `import()` ile yükler (content script modül olamaz).
- `src/content/` — sayfa içi yan panel (shadow DOM): `panel.js` (Sayfa/Nesneler/Kullanıcılar/Org sekmeleri, ID'den kayda git, Flow Builder butonu; id regex'leri `sfApi.js` ile senkron), `panel.css`, `panelData.js` (saf, test edilir), `apiNames.js`, `pageInfo.js` (FlexiPage/bileşen ağacı; aktif FlexiPage DOM'daki `forcegenerated-flexipage_<dev>_<obj>__view_js` etiketinden, bileşenler `flexipage-component2[data-component-id]`'den bulunur).
- Change set yardımcısı: `src/content/changeSet.js` (+ `changeSet.css`, saf `changeSetData.js`) Classic change set sayfalarında çalışır. Lightning Setup bu sayfaları iframe'de açtığından content script `all_frames: true`; `content.js` panel'i yalnızca üst frame'de, change set yardımcısını her frame'de yükler. Bileşen tipi ID önekinden bulunur (`lib/changeSet.js` `CS_TYPES`). Background `changeSet` (info/compare) ve `orgs` mesajlarıyla salt-okunur sorgular. Add sayfasında bileşen türü (`entityType`) POST formla seçilir, URL'de yoktur; bu yüzden sayfayı yeniden yükleme. Liste sayfalıysa (gerçek org'da 250'şer) diğer sayfalar Salesforce'un kendi pager linkiyle (`lsr`) GET ile çekilip tabloya eklenir; farklı ID önekli satır gelirse durur ve uyarır. Flow tarihi `FlowDefinition` ile `LatestVersion`'ın yenisidir. Tooling `FlexiPage`'de `LastModifiedBy`/`LastModifiedById` yok (`noBy`). Salesforce satır adlarını `<th scope="row">` olarak basar: başlık satırı = yalnızca th'den oluşan satır. Gerçek change set DOM'u henüz doğrulanmadı (DE org'larda change set yok); test fixture'ıyla doğrulandı. Aynı yardımcı Setup → Classic Email Templates listesinde (`/00X`, kind `emailTemplates`) de çalışır: satır linkleri `javascript:srcUp('/00X…')`, klasör `fcf` GET formu (pager linki taşımaz, sayfa URL'sinden/seçiciden eklenir); devOrg1'de CDP ile uçtan uca doğrulandı. Arama kutusu yazılınca tüm klasörlerdeki Classic şablonları (`lib/emailTemplates.js`, background `changeSet`/`emailTemplates`) bir kez çeker ve bu klasörde olmayan eşleşmeleri "Diğer klasörlerde" listeler; boş klasörde yalnızca başlık satırlı `table.list` kullanılır.
- Renkli sekme ikonu: `src/content/favicon.js` (canvas, yalnızca üst frame; `<head>` MutationObserver ile SF'nin ikon yeniden yazmasına karşı korunur) + saf `faviconData.js`. Org Id/env background `orgInfo`'dan, host başına `storage.local`'da 12 sa önbellek; org başına renk/etiket `storage.sync` `favicon:<orgId15>`, ayar UI'ı panelin Org sekmesinde.
- Arama karşılaştırmaları `panelData.fold()` ile yapılır (Türkçe `I→ı` yüzünden `toLocaleLowerCase('tr')` tek başına API adlarını kaçırır). Hepsi manifest `web_accessible_resources`'ta.
- `src/background.js` — panelin API çağrılarını yapar: yalnızca `READ_METHODS` listesindeki salt-okunur istemci metotları + onaylı `loginAs`.
- `scripts/dev-proxy.mjs` — sf CLI oturumlarıyla yerel geliştirme sunucusu (`app.html?dev=1`).

## Kurallar (ECC akışı: plan → test → implement → review → verify)
- **Salt-okunur:** org'a yazan (POST/PATCH/DELETE) hiçbir özellik ekleme, kullanıcı açıkça istemedikçe.
- **İstisna 1, Login As** (`lib/loginAs.js`, `modules/users.js`): kullanıcının isteğiyle eklendi. Veri yazmaz ama Audit Trail'e düşer; her kullanımda org/kullanıcı onayı gösterilir, prod'da kırmızı uyarı.
- **İstisna 2, formül düzenleme** (`lib/formulaMeta.js` `saveMetadata`, `modules/formulas.js`): kullanıcının isteğiyle eklendi. Yalnızca `ValidationRule` ve `CustomField` Tooling PATCH; kaydetmeden önce fark + org/prod onayı. `sfApi.js` istemcisi GET-only kalır.
- **İstisna 3, debug log kaydı** (`lib/traceFlags.js`, `modules/logs.js`): TraceFlag/DebugLevel oluşturma, süre uzatma, silme; ekrandaki debug logları (ApexLog) silme ("Temizle", onaylı). İş verisi değiştirmez.
- Tüm yazmalar `lib/toolingWrite.js` üzerinden geçer (`WRITE_ALLOWLIST`: metot → Tooling nesnesi). Yeni yazma eklemek = listeyi genişletmek + test + kullanıcı onayı.
- `lib/` mantığı değişince önce `tests/` altına test ekle, sonra `npm test`.
- DOM'a veri yalnızca `h()` ile; `innerHTML` sadece statik şablonlarda.
- `replaceChildren`/`append`'e `null` geçme (metin olarak "null" basar); `''` kullan.
- Uzun SOQL alan listeleri URL'yi taşırır (431) — tam kayıt için `/sobjects/X/{id}` kullan.
- Müşteri prod org'larına sorgu atmadan önce kullanıcıya sor; testte kişisel dev org'ları (devOrg1, dev-hub2) kullan.
- UI doğrulama: `dev-proxy` + headless Chrome ekran görüntüsü; eklenti yükleme testi CDP `Extensions.loadUnpacked` ile.
