# SF Toolkit

Kişisel kullanım için, Salesforce Inspector benzeri **salt-okunur** bir Chrome eklentisi. Org'da hiçbir veriyi değiştirmez; yalnızca GET istekleri yapar. İstisnalar: onaylı **Login As**, onaylı **formül düzenleme** (yalnızca validation rule / formül alanı) ve **debug log kaydı** (TraceFlag/DebugLevel).

## Modüller

| Modül | Ne yapar |
|---|---|
| **Veri Sorgula** | SOQL / Tooling sorguları, silinmiş kayıtları dahil etme, nesne ve alan paneli, sonuçları CSV veya Excel'e kopyalama, sorgu geçmişi |
| **Kayıt Detayı** | Bir kaydın tüm alanları: etiket, API adı, tip, değer; referanslardan ilgili kayda geçiş |
| **Flow'lar** | Flow arama; versiyonlar arası farkları **diyagram** ve liste olarak gösterme |
| **Yetki Karşılaştırma** | 2–4 profil veya permission set yan yana (farklı org'lardan olabilir): sistem yetkileri, nesne (R/C/E/D/VA/MA), alan, Apex, VF, uygulama ve sekme erişimi |
| **Org Karşılaştırma** | İki org arasında Flow, Apex sınıfı, trigger, validation rule, permission set ve profil farkları; Apex için satır bazlı diff |
| **Org Limitleri** | API, depolama ve diğer limitlerin kullanımı |
| **Sayfa içi panel** | Her SF sayfasında sağ kenardan açılır (Alt+Shift+S): kayıt alanları + API adları, nesne arama, kullanıcılar + Login As, org/limitler, Setup kısayolları. ID yapıştır → Enter ile kayda git. Kayıt sayfasında: etiket/API adı/değerle alan arama (vurgulu), kullanılan **Lightning sayfası (FlexiPage) ve page layout**, bileşen ağacı; bileşenleri sayfada çerçeveleme |
| **Formüller** | Validation rule ve formül alanları: renkli editör, biçimlendirme, parantez eşleştirme, alan/fonksiyon ekleme, farkı görüp onaylayarak kaydetme |
| **Debug Loglar** | Log kaydını kendin/başkası için başlat (30 dk–4 sa), logları canlı izle; özet + governor limitleri, hatalar, USER_DEBUG, SOQL (tekrarlayan sorgu/N+1 tespiti), DML, süreli zaman çizelgesi, filtrelenebilir renkli ham log |
| **Kullanıcılar** | Kullanıcı arama, gizli pencerede kullanıcı olarak giriş (Login As) |
| **Alan API adları** | Kayıt sayfasında etiketlerin yanında API adı rozetleri (sayfa içi menüden aç/kapat, tıklayınca kopyalar) |
| **Change Set yardımcısı** | Change set'e bileşen ekleme ve change set detay sayfalarında (Classic ya da Lightning Setup) kendiliğinden açılır: API adı, son değiştiren ve tarih kolonları, en son değişen en üstte, arama, kolonlara göre sıralama, tüm satırları tek sayfada gösterme, görünenleri seçme. **Hedef org** ile karşılaştırma: Hedefte yok / Farklı / Aynı / Hedefte var; hedefte daha yeni değişiklik uyarısı; Apex, Flow ve validation rule için **Farkı gör**. Bileşeni change set'e eklemek yine Salesforce'un kendi butonuyla yapılır |
| **Renkli sekme ikonu** | Her Salesforce sekmesinin ikonu org'a göre renklenir: prod kırmızı, sandbox turuncu (sandbox adından 1–2 harf, ör. `acme--uat` → **UA**), developer/scratch yeşil. Panelin **Org** sekmesinden org başına renk ve etiket seçilir (`chrome.storage.sync`), açık tüm sekmelere hemen uygulanır |
| **REST Explorer** | REST uç noktalarını gezinme (yalnızca GET) |

**Erişim yolları:**
- Her Salesforce sayfasında sağ kenardaki sekme veya **Alt+Shift+S**. Kayıt ve Flow Builder sayfalarında, o sayfaya özel seçenekler en üstte çıkar.
- Araç çubuğundaki eklenti ikonu.

**Org seçici:** Uygulamanın sağ üstündedir ve tarayıcıda giriş yapılmış tüm org'ları listeler. Prod org'lar kırmızı **PROD** rozeti ve üstte kırmızı şeritle işaretlenir.

## Kurulum
1. `chrome://extensions` → **Geliştirici modu** açık
2. **Paketlenmemiş öğe yükle** → bu klasör
3. Kod değişince eklenti kartındaki ↻ ile yenile

## Geliştirme
```bash
npm test                                   # birim testleri
node scripts/dev-proxy.mjs devOrg1 dev-hub2  # sf CLI oturumlarıyla yerel geliştirme sunucusu
# → http://127.0.0.1:8765/src/app.html?dev=1   (Chrome'a yüklemeden gerçek org verisiyle UI)
npm run package                            # dist/sf-toolkit.zip
```
`dev-proxy` erişim token'larını yalnızca bellekte tutar ve sadece GET isteklerini iletir.

## Gizli pencere

Gizli pencere açılmazsa `chrome://extensions` → SF Toolkit → Ayrıntılar → **Gizli modda izin ver** seçeneğini açın. Tarayıcıda gizli mod politika ile kapalıysa "Yeni sekmede" seçeneğini kullanın.
