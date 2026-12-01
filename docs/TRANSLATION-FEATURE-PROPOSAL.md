# Çeviri özelliği — altyapı incelemesi ve sağlayıcı önerisi

**Durum:** Araştırma / karar bekliyor. Bu dalda ücretli servis etkinleştirilmedi, API anahtarı eklenmedi, production kodu değiştirilmedi.

**İnceleme tarihi:** 2026-12-01  
**Dayanak:** `origin/main` (`c383da4`) ve canlı v159 kodu.

## 1. Mevcut altyapı

### Zaten olanlar

- **Seçim araç çubuğu** PDF/EPUB okuyucusunda var:
  - `spike/app/public/index.html`: `#hlCopy`, `#hlCopyCite`, `#hlExplain`, `#hlSummarize`, `#hlBoard`.
  - **`Çevir` düğmesi yok.**
- **Açıkla/Özetle** için Cloudflare Workers AI istemcisi var:
  - `spike/app/ai-selection.mjs`
  - Sağlayıcı: `https://api.cloudflare.com/client/v4/accounts/<account>/ai/run/<model>`
  - Seçim başına azami **2.000 karakter**, 20 sn timeout.
  - Varsayılan limitler: **5/dakika**, **30/kullanıcı/gün**, **100/global/gün**; admin panelinden düşürülebilir, ortam değişkenleri dış sınır.
  - Seçili metin ve cevap **loglanmıyor**; yalnız `user`, `book`, `chars`, `outcome`, `ms` alanları loglanıyor.
- **Admin ayarı** için mevcut desen:
  - `spike/app/ai-settings.mjs`: `enabled`, limitler, izinli koleksiyonlar; token/account/model yalnız ortamda.
  - Ayar değişiklikleri audit'e yazılıyor; içerik yazılmıyor.
  - Başlangıç durumu **kapalı**.
- **Yerel Belgelerim**:
  - `spike/app/public/local-documents.mjs`: yerel kayıtlar, notlar, ilerleme; `exportLocalData()` yalnız kullanıcı “Yedek dışa aktar” dediğinde çalışır.
  - `index.html`: `#localDocsExport`, `#localDocsIncludeFiles`; dosyaların pakete katılması ayrı kullanıcı seçimi.
  - **Mevcut dışa aktarma engeli sessizce kaldırılmamalı.** Çeviri, yerel metni cihazdan çıkaran **yeni** bir işlemdir; yedek dışa aktarmayla aynı şey değildir.

### Sonuç

Mevcut **seçim menüsü ve Cloudflare istemcisi** yeniden kullanılabilir; ancak **hazır bir çeviri servisi veya `Çevir` endpoint'i yok**. İlk sürüm yine de yeni bir sağlayıcı sözleşmesi/anahtarı gerektirmeden, mevcut Cloudflare hesabıyla pilot edilebilir. Bu bir sağlayıcı seçimi değildir; aşağıdaki kalite kapısı geçilmeden etkinleştirilmemelidir.

## 2. Sağlayıcı karşılaştırması

> Fiyatlar 2026-12-01'de sağlayıcıların herkese açık sayfalarından alınmıştır. Sözleşme, KDV, bölge ve hacim indirimi nedeniyle fatura öncesi teyit gerekir. “Yaklaşık” işaretli satırlar bütçe tahminidir, teklif değildir.

| Seçenek | Mevcut entegrasyon | Kalite / kapsam | Maliyet | Veri saklama | İlk sürüm için değerlendirme |
|---|---|---|---|---|---|
| **Cloudflare Workers AI — `@cf/meta/m2m100-1.2b`** | **Var**: aynı hesap, token, limit/audit deseni | 100 dilli many-to-many NMT; akademik Türkçe kalitesi ölçülmeli | **$0,342 / 1M input token + $0,342 / 1M output token**; 10.000 neuron/gün ücretsiz; sonrası $0,011/1.000 neuron | **Zero data retention**, standard inference; **training için kullanılmıyor**; AI Gateway logging açılırsa durum değişir | **Önerilen pilot**: yeni tedarikçi/anahtar yok, en düşük maliyet; kalite kapısı zorunlu |
| **Google Cloud Translation Advanced** | Yok | Güçlü NMT/LLM seçenekleri; Advanced bölgesel endpoint | Liste fiyatı NMT için **yaklaşık $20 / 1M karakter**; model/hacim ile değişir | Metin **bellekte tutulup kalıcı saklanmıyor**, eğitimde kullanılmıyor; global endpointte bölge garantisi yok, Advanced bölgesel endpoint | Kalite/SLA öncelikliyse **1. yedek**; yeni GCP projesi, DPA ve maliyet onayı gerekir |
| **Azure AI Translator** | Yok | Güçlü kurumsal NMT; çok dilli | Liste fiyatı standard için **yaklaşık $10 / 1M karakter**; ücretsiz katman/limit teyit edilmeli | Metin **kalıcı saklanmıyor**; doküman çevirisi geçici saklanıp hard-delete | Google’a alternatif; yeni Azure/DPA ve bölge seçimi gerekir |
| **DeepL API** | Yok | Avrupa dillerinde yüksek kalite; akademik alıntıda iyi | Ücretli API planı; kullanılan karakter dahil kotaya göre; plan/limit sayfasından teyit | Çeviri metni **işlem sonrası hemen siliniyor** (API Growth/Enterprise koşulları) | Kalite yüksek, fakat yeni tedarikçi + plan maliyeti; Türkçe kalite testi gerekir |
| **Self-hosted LibreTranslate / NLLB** | Yok | Model/kapsam ve donanıma bağlı; en yüksek veri kontrolü | Yazılım ücretsiz; CPU/ARM kapasitesi, bakım ve model lisansı maliyeti | Metin dışarı çıkmaz | İlk sürüm için operasyonel yük fazla; uzun vadeli seçenek |

### Kaba maliyet senaryosu

Varsayım: günde **500 kısa seçim**, seçim başına **300 karakter** → ayda yaklaşık **4,5 milyon karakter**. Token/karakter oranı modele ve dile göre değişir; aşağıdaki tablo bütçe büyüklüğü içindir.

| Sağlayıcı | Yaklaşık aylık büyüklük | Not |
|---|---|---|
| Cloudflare `m2m100` | birkaç doların altında | 10.000 ücretsiz neuron/gün; $0,342/M input + output token; tokenizer ve çıktı uzunluğu belirleyici |
| Google Advanced | ~$90 | ~$20/M karakter varsayımı; model/bölge/indirimle değişir |
| Azure Translator | ~$45 | ~$10/M karakter varsayımı; katman/ücretsiz kota teyit edilmeli |
| DeepL API | Plan kotasına bağlı | Sabit plan + dahil karakter; plan fiyatı ve kota güncel sayfadan teyit edilmeli |

Bu senaryo gerçek kullanım tahmini değildir; pilotta gerçek seçim uzunluğu ve günlük hacim ölçülmelidir.

### Kaynaklar

- Cloudflare Workers AI veri kullanımı: <https://developers.cloudflare.com/workers-ai/platform/data-usage/> — zero data retention, no training, standard inference; logging/caching/stateful özellikler istisna.
- Cloudflare fiyatlandırma: <https://developers.cloudflare.com/workers-ai/platform/pricing/> — 10.000 neuron/gün ücretsiz, $0,011/1.000 neuron.
- Cloudflare `m2m100-1.2b`: <https://developers.cloudflare.com/workers-ai/models/m2m100-1.2b/> — model kimliği, çeviri parametreleri, **$0,342/M input ve output token**, zero data retention.
- Google Cloud Translation veri kullanımı: <https://docs.cloud.google.com/translate/data-usage> — metin yalnız hizmet için bellekte; kalıcı saklama yok; eğitimde kullanım yok; Basic global, Advanced bölgesel endpoint.
- Google Cloud Translation fiyatlandırma: <https://cloud.google.com/translate/pricing> — model/hacme göre liste fiyatı; teklif öncesi teyit.
- Azure Translator veri gizliliği: <https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/translator/data-privacy-security> — metin çevirisi kalıcı saklanmıyor; doküman çevirisi geçici saklanıp hard-delete.
- Azure Translator fiyatlandırma: <https://azure.microsoft.com/en-us/pricing/details/translator/> — katman/hacme göre; teklif öncesi teyit.
- DeepL API planları: <https://support.deepl.com/hc/en-us/articles/360021200939-DeepL-API-plans> — API planları, kullanım limitleri, metnin işlem sonrası silinmesi.
- DeepL güvenlik/veri koruma: <https://www.deepl.com/en/pro-data-security>.
- DeepL fiyatlandırma: <https://www.deepl.com/en/pro#api>.

## 3. Öneri

### Karar önerisi

**İlk pilot için Cloudflare Workers AI `m2m100-1.2b`**; ancak **sağlayıcı nihai olarak seçilmiş sayılmaz** ve ücretli kullanım açılmaz. Gerekçe:

1. Mevcut Cloudflare hesabı, tokenı, limit ve audit altyapısı zaten var; yeni tedarikçi/DPA/anahtar yönetimi yok.
2. Zero data retention ve “training yok” taahhüdü, seçili kısa metin için uygun.
3. Maliyet, karakter başına çeviri API’lerine göre çok düşük; 10.000 neuron/gün ücretsiz kota pilot için yeterli olabilir.
4. Mevcut seçim araç çubuğuna `Çevir` eklemek, belge metnini ve okuma konumunu değiştirmeyen küçük panel için en küçük değişiklik.

**Kalite kapısı:** Türkçe→İngilizce ve İngilizce→Türkçe, 20–30 akademik/teknik pasajda kör değerlendirme. Hata/terminoloji/kayıp eşiği kabul edilmezse **Google Cloud Translation Advanced**’a geçilir; Azure ikinci yedek, DeepL üçüncü seçenektir. Pilot sırasında sağlayıcı adı ve veri akışı kullanıcıya açıkça gösterilir.

### İlk sürüm sözleşmesi

- **Tetikleme:** Yalnız kullanıcı seçili metinde **Çevir**’e bastığında ağ isteği. Tam PDF/EPUB, tüm bölüm veya arka plan metni gönderilmez.
- **Hedef dil:** Ayrı seçim; arayüz diliyle bağlı değil. Kaynak dil otomatik algılanabilir; kullanıcı sonucu görebilir.
- **Girdi:** Seçili metin, azami **2.000 karakter** (mevcut AI sınırıyla aynı); üstünde “seçim çok uzun” hatası. Metin sunucuda kırpılmaz; istemci açıkça uyarır.
- **Onay/şeffaflık:** Panel/istek öncesi “Şu metin ve hedef dil, çeviri için **<sağlayıcı>** servisine gönderilecek (N karakter)” gösterilir. **Belgelerim** yerel belgesinde ayrıca “Bu belge cihazınızda; seçili metin çeviri için cihaz dışına gönderilecek” onayı istenir. Onay olmadan istek yok.
- **Sonuç:** Yalnız küçük panel; belge DOM’u, seçim, scroll/CFI/konum değişmez. Paneller kapatılabilir; sonuç kalıcılaştırılmaz.
- **Gizlilik:** API anahtarı yalnız sunucuda. Seçili metin ve cevap **loglanmaz**, veritabanına yazılmaz, audit’e içerik girmez. Audit yalnız ayar değişikliği ve sayaç/outcome. AI Gateway logging/caching kapalı.
- **Limit/hata:** Kullanıcı başına dakika/gün ve global günlük kota; timeout; `429`, `provider_timeout`, `provider_error`, `selection_too_long`, `feature_disabled`, `consent_required` ayrı mesajlar. Sağlayıcı hatasında metin tekrar gönderilmez; kullanıcıya yeniden dene seçeneği.
- **Feature flag:** Yeni `translation` ayarı; **varsayılan kapalı**. Ortam `TRANSLATION_ENABLED=0` dış sınır; admin panelinden açılır/kapatılır; açma/kapama auditlenir.
- **Belgelerim:** Mevcut yedek dışa aktarma davranışı olduğu gibi kalır. Çeviri, yedek dışa aktarmanın yerine geçmez ve onu sessizce açmaz. Yerel belge için ayrı, açık onay olmadan dışarı gönderim yok.
- **Seçim menüsü:** Mevcut `#hlCopy/#hlCopyCite/#hlExplain/#hlSummarize/#hlBoard` yanına `#hlTranslate`; yalnız özellik açık ve metin seçiliyken görünür. Klavye erişimi/ARIA etiketi dahil.

### Kapsam dışı (ilk sürüm)

- Tam belge çevirisi, toplu çeviri, otomatik çeviri, çeviri geçmişi, çeviri notu kaydetme.
- Sağlayıcı hesabı/ücretli plan açma, production feature flag açma.
- Yerel belge dosyasını sağlayıcıya yükleme; yalnız seçili metin.

## 4. Açık kararlar

1. Pilot sağlayıcısı ve modeli (öneri: Cloudflare `m2m100`, kalite kapısı şartıyla).
2. Hedef dil listesi ve kaynak dil algılama davranışı.
3. Kullanıcı/günlük kota ve kurum bazlı maliyet üst sınırı.
4. DPA/veri işleme bölgesi ve saklama koşullarının hukuk/uyum onayı.
5. Cloudflare kalite kapısı geçmezse Google Advanced’a geçiş kriteri.
6. Admin panelinde çeviri ayarının kapsamı (tüm katalog / belirli koleksiyonlar).

**Bu kararlar verilmeden kod, API anahtarı, ücretli plan veya production entegrasyonu yok.**

## Pilot güncellemesi — 2026-12-01

Cloudflare `m2m100-1.2b` ile 40 sentetik örnek üzerinden sınırlı pilot tamamlandı:

- 39/40 başarılı, **%2,5 hata**; ortalama **943 ms**, p95 **2.513 ms**.
- 2.000 karakter denemesi marker’ı kaybetti ve anlamsız çıktı üretti; **sessiz kesilme riski** nedeniyle sınır testi başarısız.
- Terimlerde ciddi hatalar (`construct validity` → “İnşaat validesi”), pasaj sonlarında olumsuzluk/ana tema atlamaları görüldü.
- **İnsan değerlendirmesi tamamlanmadı.** Bu nedenle kalite “geçti” ilan edilmedi; ancak çıktılar akademik TR↔EN ilk sürüm için yeterli görünmüyor.
- Öneri: **Google Cloud Translation Advanced ile aynı örnekler üzerinden karşılaştırma pilotu**. Otomatik sağlayıcı değişimi, ücretli plan/kota artırımı veya production entegrasyonu yok.

Pilot ayrıntıları: `spike/app/translation-pilot/PILOT-RESULTS-2026-12-01.md`.
