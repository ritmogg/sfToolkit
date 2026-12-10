# SF Toolkit

Kişisel kullanım için, Salesforce Inspector benzeri bir Chrome eklentisi (Manifest V3, build adımı yok). Varsayılan olarak **salt-okunurdur**: org'a yalnızca okuma istekleri gider. Yazma yapan birkaç özellik kullanıcının isteğiyle eklendi; hepsi tek bir izin listesinden geçer, her çalıştırmada org ve işlem onayı ister, prod org'da org adını yazmadan çalışmaz (bkz. [Yazan özellikler](#yazan-özellikler)).

## Modüller

### Veri
| Modül | Ne yapar |
|---|---|
| **Veri Sorgula** | SOQL / Tooling sorguları; **otomatik tamamlama** (nesne, alan, `Owner.` zinciri, picklist değerleri, alt sorgu; Ctrl+Space), org başına **kayıtlı sorgular** (JSON dışa/içe aktarma), silinmiş kayıtlar, CSV/Excel'e kopyalama, sorgu geçmişi, **sorgu planı** (index kullanımı, tablo taraması riski) |
| **Kayıt Detayı** | Kaydın tüm alanları (etiket, API adı, tip, değer), referanslardan ilgili kayda geçiş, **Alan geçmişi** sekmesi (izlenen alanlar, lookup değişiklikleri birleştirilmiş), **Karşılaştır** ve **Benzer kayıtlar** butonları |
| **Kayıt Karşılaştırma** | 2–4 kaydı (aynı ya da farklı org'larda) alan alan yan yana; yalnızca farklar, CSV |
| **Benzer Kayıtlar** | Bir kayda benzeyen olası kopyalar (ad, e-posta, telefon, alan adı; Türkçe ve şirket eki duyarlı puanlama) ya da bir nesnenin tamamında kopya kümeleri; "Karşılaştır" ile yan yana |
| **Veri Yükle** | CSV/Excel yapıştır → insert, update, upsert (External ID), delete. Otomatik alan eşleme, Türkçe sayı/tarih biçimleri; ≤2000 satır REST, üstü Bulk API 2.0; sonuç CSV'si |
| **Sandbox Seed** | Kaynak org'dan (ör. prod) seçilen kayıtları **alt ve üst ilişkileriyle** sandbox/Developer Edition'a kopyalar: en fazla 3 seviye alt kayıt, kullanıcı/record type/kuyruk eşleme, kişisel verilerde **maskeleme**, önce kuru çalıştırma (plan + hedefte çalışacak otomasyonlar), **Geri al**, kayıtlı tarifler |

### Metadata
| Modül | Ne yapar |
|---|---|
| **Flow'lar** | Flow arama; versiyonlar arası farkları **diyagram** ve liste olarak gösterme |
| **Flow Bakımı** | Eski pasif versiyonları toplu silme ("aktif + en yeni 2 pasif versiyonu koru"), silmeden önce metadata JSON yedeği; toplu aktif/pasif yapma |
| **Flow Hataları** | Hata veren flow interview'ları ve interview logları |
| **Formüller** | Validation rule ve formül alanları: renkli editör, biçimlendirme, parantez eşleştirme, farkı görüp onaylayarak kaydetme |
| **Picklist Yöneticisi** | Değerler, record type dağılımı, bağımlı picklist matrisi, değer başına kayıt sayısı, kullanılmayan değerler, global/standard value set'ler |
| **E-posta Şablonu Önizleme** | Classic ve Lightning şablonu gerçek bir kaydın verisiyle doldurulmuş olarak gösterir (HTML güvenli çerçevede); boş kalan birleştirme alanlarını nedeniyle listeler |
| **Custom Label'lar** | Arama ve detay, **çeviri matrisi**, nerede kullanıldığı, kalite kontrolleri, iki org karşılaştırma, `package.xml`; **toplu oluştur/güncelle** ve **çeviri yükle** (CSV/Excel) |
| **Neler Çalışır?** | Bir nesnede insert/update/delete'te çalışan her şey **Order of Execution** sırasıyla: trigger'lar, before/after flow'lar, validation, duplicate/assignment/auto-response kuralları, workflow, Process Builder |
| **Nerede Kullanılıyor** | Alan, flow, Apex, label… için bağımlılıklar (`MetadataComponentDependency`) |
| **Kullanılmayan Metadata** | Referansı olmayan özel alanlar (isteğe bağlı dolu kayıt sayısı), aktif versiyonu olmayan flow'lar, atanmamış permission set/gruplar. "Referans yok ≠ silinebilir" uyarısıyla |
| **Alan Doluluk Oranı** | Bir nesnenin her alanının kaç kayıtta dolu olduğu (tam sayım ya da son kayıtlardan örnek, isteğe bağlı WHERE); boş, %5/%25 altı ve referanssız özel alanlar, yeni alan işareti; CSV. Panelde Nesneler → "Doluluk" |

### Karşılaştırma
| Modül | Ne yapar |
|---|---|
| **Yetki Karşılaştırma** | 2–4 profil veya permission set yan yana (farklı org'lardan olabilir): sistem, nesne (R/C/E/D/VA/MA), alan, Apex, VF, uygulama, sekme |
| **Org Karşılaştırma** | İki org arasında Flow, Apex, trigger, validation rule, permission set ve profil farkları; Apex için satır bazlı diff |
| **Değişiklik Özeti** | Seçilen tarih aralığında org'da ne değişti: metadata + Setup Audit Trail tek raporda; CSV, Markdown, `package.xml` |
| **Deploy Öncesi Kontrol** | Bileşen listesi, package.xml ya da Değişiklik Özeti'nden: eksik bağımlılıklar, hedefte üzerine yazılacak (hedefte daha yeni) bileşenler, test kapsamı, flow sürümleri, FLS uyarısı, hedef org türü; Markdown kontrol listesi. Change set sayfasından da açılır |
| **Sabit Id Taraması** | Apex, Visualforce, LWC/Aura, flow, validation rule, formül, label ve custom metadata/setting içine gömülü kayıt Id'lerini bulur, neyi gösterdiğini çözer; hedef org seçilirse aynı Id'nin ya da ad/DeveloperName karşılığının orada olup olmadığına bakar ("hedefte farklı Id"); CSV |
| **Org Fotoğrafı** | Org metadata'sının o anki halini tarayıcıya kaydeder; iki fotoğrafı, fotoğrafla canlı org'u ya da iki farklı org'u (sandbox sapması) karşılaştırır; CSV, Markdown |

### Geliştirici
| Modül | Ne yapar |
|---|---|
| **Debug Loglar** | Log kaydını kendin/başkası için başlat (30 dk–4 sa), canlı izle; governor limitleri, hatalar, USER_DEBUG, SOQL (N+1 tespiti), DML, filtrelenebilir ham log; **zaman çizelgesi** (trigger/flow/SOQL/DML süreleri, yakınlaştırma) ve **Sorunlar** (döngüde SOQL/DML, en yavaş adımlar, limit yüzdeleri) |
| **Test Kapsamı** | Sınıf ve trigger'ların test kapsamı, %75 altı ve deploy engeli olan trigger'lar, kapsanmayan satırlar kodun üzerinde; CSV |
| **API Sürümü Denetimi** | Emekli (≤ 30.0) ve eski API sürümündeki Apex, trigger, Visualforce, Aura/LWC, flow ve Visualforce e-posta şablonları; türe göre özet, sürüm dağılımı, yönetilen paketleri gizleme; CSV |
| **Hata Çözücü** | Kullanıcının gördüğü hata mesajını yapıştırın: validation rule, custom label (çeviriler dahil), flow hata mesajları ve Apex metinlerinde arayıp kaynağını bulur |
| **REST Explorer** | REST uç noktalarını gezinme (yalnızca GET) |

### Org
| Modül | Ne yapar |
|---|---|
| **Kullanıcılar** | Kullanıcı arama; profil ve role tıklayınca Setup'ta açılır; **Login As** (gizli pencerede); "Yetkiler" ile yetki atamaya geçiş |
| **Kullanıcı Pasifleştirme Etkisi** | Bir kullanıcıyı pasif yapmadan önce: sahip olduğu kayıtlar, adına çalışan zamanlanmış işler, running user olduğu dashboard'lar, alıcısı olduğu email alert'ler ve owner atayan field update'ler, kuyruk/grup üyelikleri, bekleyen onaylar ve bağlı kullanıcılar, Id'si ya da kullanıcı adı geçen flow ve Apex; API'de olmayan ayarlar için Setup linkli kontrol listesi. Kullanıcılar listesinden de açılır |
| **Yetki Atama** | Kullanıcılara permission set / permission set group atama ve kaldırma; kullanıcı × yetki önizleme matrisi |
| **Erişim Analizi** | "Bu kullanıcı bu kaydı neden görüyor/göremiyor?" adım adım: nesne yetkisi, OWD, sahiplik, rol hiyerarşisi, grup ve kural paylaşımları, ekipler. Alan bazında FLS matrisi |
| **Yetki Riski** | Modify All Data, View All Data, Author Apex gibi güçlü yetkiler kimde ve hangi profil / permission set / gruptan geliyor; risk puanı, hiç giriş yapmamış yetkili kullanıcılar gibi bulgular; CSV |
| **Paylaşım Kuralları** | Nesne bazında OWD; **sharing rule tanımları** (kriter, kimin kayıtları, kime, erişim) ve oluşturdukları paylaşım satırlarının kayıt sayıları; rol hiyerarşisi; gruplar ve kuyruklar |
| **Audit Trail** | Setup Audit Trail: tarih, kullanıcı, bölüm filtreleri; Login As ve delegated user satırları işaretli |
| **Sandbox Refresh Kontrolü** | Refresh sonrası riskler: prod'u gösteren entegrasyon adresleri, çalışacak zamanlanmış işler, gerçek e-postalı kullanıcılar, maskelenmemiş kişisel veri |
| **Org Sağlığı** | Limitler, kayıt sayıları, lisanslar, süresi dolan sertifikalar, başarısız girişler, dondurulmuş kullanıcılar, API kullanım eğilimi |
| **Zamanlanmış İşler** | Zamanlanmış Apex/flow işleri (cron ifadesi Türkçe açıklamalı) ve async Apex işleri |
| **Org Limitleri** | API, depolama ve diğer limitlerin kullanımı |

## Sayfa içi araçlar
- **Yan panel** (her Salesforce sayfasında sağ kenar ya da **Alt/⌥+Shift+S**):
  - **Sayfa:** kayıt alanları ve API adları, alan arama, kullanılan Lightning sayfası (FlexiPage), page layout, bileşen ağacı. Ayrıca:
    - **Alan düzenleme:** kalem ikonuyla alan değeri değiştirip kaydetme. Picklist'ler kayıt tipine ve bağımlı picklist'e göre süzülür, çoklu seçim onay kutularıyla yapılır.
    - **Bu alanı ne değiştiriyor?** (şimşek ikonu): alan geçmişi, alana yazan flow'lar, workflow alan güncellemeleri ve trigger'lar.
    - **Sayfa ağırlığı:** bileşen, related list ve alan sayısı, yaklaşık yüklenme süresi.
    - **Kullanıcı gözüyle:** seçilen kullanıcının bu kaydı ve alanlarını görüp düzenleyebildiği, hangi layout'u aldığı.
    - Panel açılınca ve "Yenile" ile veriler org'dan yeniden okunur.
  - **Nesneler:** nesne arama, "Veri yükle", "Doluluk" (alan doluluk oranı) ve **"Neler çalışır?"**.
  - **Kullanıcılar:** profil/rol linkleri ve Login As.
  - **Org:** **Custom label bul**, **Hata mesajı çöz**, sekme ikonu ayarı, limitler, Setup kısayolları.
  - Panelin arama kutusuna bir ID yapıştırıp Enter'a basınca o kayda gidilir.
- **Custom label bul:** sayfada gördüğünüz bir metni seçin; panel o metni üreten custom label'ı bulur. `{0}` gibi parametreli değerleri ve çevirileri de eşler. Bulunan label'ın Apex, LWC, Aura ve formül kullanımları tek tıkla kopyalanır.
- **Hızlı arama** (**⌘K** Mac'te, **Ctrl+K** Windows/Linux'ta). Uygulamada ve panelde çalışır. Şunlarda arar:
  - Setup sayfaları
  - nesneler (`Account.` yazınca alanları)
  - flow, Apex, profil, kullanıcı
  - toolkit modülleri
- **Kısayollar:** Alt/⌥+Shift ile birlikte:
  | Tuş | İşlev |
  |---|---|
  | S | Panel |
  | H | Setup |
  | O | Object Manager |
  | Q | Sorgula |
  | R | Kayıt |
  | C | ID kopyala |

  `?` tuşu tüm kısayolları gösterir. Tarayıcı kısayolları `chrome://extensions/shortcuts` sayfasından değiştirilebilir.
- **Flow Builder:** flow'daki email alert'lerin şablonlarına tek tıkla gitme; versiyon karşılaştırma butonu.
- **Change Set yardımcısı** (change set ekleme/detay sayfaları ve Classic e-posta şablonu listesi):
  - API adı, son değiştiren ve tarih kolonları; arama; tüm sayfaları tek tabloda gösterme.
  - Tarih aralığı filtresi.
  - **Org'da değişenleri listele:** change set'e eklenmemiş değişiklikleri bulur.
  - **Hedef org ile karşılaştırma:** Hedefte yok / Farklı / Aynı ve Farkı gör.
  - **Seçip ekleme:** taramada bulunanları seçip change set'e ekleme; **otomatik** (yardımcı her tür için Salesforce'un kendi Add butonuna basar, "Durdur" ile kesilebilir) ya da adım adım.
  - **Eksikleri bul:** change set'teki bileşenlerin kullandığı ama set'te olmayan özel bileşenler; seçilenler ekleme sırasına girer.
  - **Deploy kontrolü:** change set'in bileşenleriyle Deploy Öncesi Kontrol modülünü açar.
- **Alan API adları:** kayıt sayfasında etiketlerin yanında API adı rozetleri (tıklayınca kopyalanır).
- **Renkli sekme ikonu:** prod kırmızı, sandbox turuncu (sandbox adından 1–2 harf), developer yeşil; org başına renk/etiket panelin Org sekmesinden seçilir.

**Org seçici:** Uygulamanın sağ üstündedir ve tarayıcıda giriş yapılmış tüm org'ları listeler. Prod org'lar kırmızı **PROD** rozeti ve üstte kırmızı şeritle işaretlenir.

## Yazan özellikler
Bunların dışında eklenti org'a hiçbir şey yazmaz. Tüm yazmalar `src/lib/toolingWrite.js` izin listesinden geçer; her biri önizleme + onay ister, prod veya türü bilinmeyen org'da org adını yazmadan buton açılmaz.

| Özellik | Ne yazar |
|---|---|
| Login As | Veri yazmaz, Audit Trail'e düşer |
| Formüller | Validation rule ve formül alanı (Tooling PATCH) |
| Debug Loglar | TraceFlag / DebugLevel oluşturma, uzatma, silme; ekrandaki logları silme |
| Veri Yükle | Kayıt insert/update/upsert/delete (prod'da silme kapalı) |
| Flow Bakımı | Pasif flow versiyonlarını silme (aktif ve en yeni versiyon korunur), aktif/pasif yapma |
| Yetki Atama | Yalnızca permission set atamaları |
| Custom Label'lar | Label ve çeviri oluşturma/güncelleme (silme yok) |
| Sandbox Seed | Yalnızca sandbox / Developer Edition hedefe kayıt ekleme ve kendi eklediklerini geri alma; prod hedef reddedilir |
| Change set otomatik ekleme | API ile yazmaz; tek onaydan sonra Salesforce'un kendi change set Add formunu kullanır. Yalnızca ekler, çıkarmaz |
| Panelden alan düzenleme | Tek kaydın değişen alanları (tek PATCH); yazmadan hemen önce kayıt yeniden okunur, arada değişmişse reddedilir |

**Okuma istisnası:** Paylaşım Kuralları, kural tanımlarını Metadata API `readMetadata` ile okur. Bu API yalnızca POST kabul ettiği için ayrı bir geçitten gider ([metadataRead.js](src/lib/metadataRead.js)). Geçit yalnızca bu işlemi ve `SharingRules` tipini kabul eder; org'da hiçbir şey değiştirmez.

## Dil

Arayüz dili seçilebilir: **Türkçe** veya **English**. Uygulamanın üst çubuğundaki dil seçiciden, eklenti popup'ından ya da Salesforce sayfasındaki panelin **Org** sekmesindeki "Dil / Language" bölümünden değiştirilir; tercih Chrome profilinizle senkronlanır ve tüm sayfalara uygulanır. Seçim yapılmadıysa tarayıcı dili kullanılır.

## Kurulum
1. `chrome://extensions` → **Geliştirici modu** açık
2. **Paketlenmemiş öğe yükle** → bu klasör
3. Kod değişince eklenti kartındaki ↻ ile yenile

## Geliştirme
```bash
npm test                                   # birim testleri (node --test)
node scripts/dev-proxy.mjs devOrg1 dev-hub2  # sf CLI oturumlarıyla yerel geliştirme sunucusu
# → http://127.0.0.1:8765/src/app.html?dev=1   (Chrome'a yüklemeden gerçek org verisiyle UI)
npm run package                            # dist/sf-toolkit.zip
```
`dev-proxy` erişim token'larını yalnızca bellekte tutar ve sadece GET isteklerini iletir. sf CLI maskeli token verirse istekleri `sf api request rest` ile iletir. Bu yüzden yazan özellikler ve sharing rule tanımları `?dev=1` modunda çalışmaz, eklentide çalışır.

## Gizli pencere
Login As için gizli pencere açılmazsa `chrome://extensions` → SF Toolkit → Ayrıntılar → **Gizli modda izin ver** seçeneğini açın. Tarayıcıda gizli mod politika ile kapalıysa "Yeni sekmede" seçeneğini kullanın.
