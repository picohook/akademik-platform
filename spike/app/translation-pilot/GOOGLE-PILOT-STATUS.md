# Google Cloud Translation Advanced — pilot hazırlık durumu

**Tarih:** 2026-12-01  
**Durum:** Adaptör ve testler hazır; **canlı Google pilotu çalıştırılmadı**.

## Yetki / kota kontrolü

`gcloud auth login agursel@gmail.com` sonrası salt-okunur kontrol:

```text
active account:  agursel@gmail.com
project:         libedge-drive-integration (819576189288)
token refresh:   OK
billing:         getBillingInfo OK — billingEnabled: true
service:         translate.googleapis.com — state: DISABLED
quota:           translate.googleapis.com/default — 3.000.000 chars/min proje
```

Bu nedenle:

- Faturalandırma **açık**; yeni faturalandırma gerekmiyor.
- Cloud Translation API **kapalı** (`state: DISABLED`).
- Proje kotası okunabildi: genel model **3.000.000 karakter/dakika/proje**, **3.000 istek/dakika/proje**, günlük limit `-1` (sınırsız). Bu pilot için yeterli; **kota artırımı gerekmiyor**.
- API kapalı olduğu için **hiç çeviri çağrısı yapılmadı**.
- Servis hesabı/anahtarı **oluşturulmadı**; yeni ücretli plan/faturalandırma/kota artırımı **yapılmadı**.

## Tam olarak gereken değişiklik

Tek zorunlu değişiklik:

> Proje yöneticisi `libedge-drive-integration` projesinde **Cloud Translation API**’yi (`translate.googleapis.com`) etkinleştirmeli.

Bu işlem proje yöneticisi/owner tarafından konsolda veya yetkili Service Usage Admin ile yapılabilir. **Pilot hesabına Service Usage Admin verilmesi gerekmez.** API’yi ben açmayacağım.

API açıldıktan sonra, yalnız gerekirse:

- Çağrı `PERMISSION_DENIED` verirse hesaba **Cloud Translation User** (`roles/cloudtranslate.user`) verilmeli.
- Çağrı `serviceusage.services.use` hatası verirse **Service Usage Consumer** (`roles/serviceusage.serviceUsageConsumer`) verilmeli.
- Her iki durumda da yalnız eksik izin/rol eklenir; servis hesabı veya anahtar oluşturulmaz.

## Pilot durumu

- 48 örnek / 11.000 karakter sınırı kodda hazır; otomatik tekrar yok.
- API kapalı olduğu için pilot **çalıştırılmadı**.
- API açıldıktan sonra yalnız 48 çağrı yapılacak; yeni faturalandırma/kota artışı olmayacak.

Pilot komutu (token komut satırına yazılmaz):

```bash
TRANSLATION_GOOGLE_PROJECT=libedge-drive-integration \
TRANSLATION_GOOGLE_LOCATION=global \
TRANSLATION_GOOGLE_ACCESS_TOKEN=... \
node spike/app/translation-pilot/run-google-pilot.mjs
```

## Kapsam ve maliyet

- Aynı **40 sentetik örnek**
- Ek **8 uzun pasaj**: 250/500/1.000/2.000 karakter civarı, iki yönde dörder
- Toplam **48 örnek**, **10.257 karakter**, 48 çağrı
- Google Advanced liste fiyatı ~**$20 / 1M karakter** varsayımıyla yaklaşık **$0,21**
- Projenin ücretsiz aylık karakter kotası varsa bu pilotun ücret doğurması beklenmez; **kotayı/faturayı etkinleştirmeden önce teyit gerekir.**

## Hazır olanlar

- `google-adapter.mjs`: v3 `projects/{project}/locations/{location}:translateText`; OAuth access token; yalnız `contents`, `mimeType`, kaynak/hedef dil; 2.000 karakter üstünü istek öncesi reddeder; içerik loglamaz.
- `google.test.mjs`: 13 test (adaptör, hata/timeout, ayrı Google env, fixture son cümle kontrolü).
- `long-examples.json`: 8 uzun sentetik pasaj; her son cümlede sayı + olumsuzluk + sonuç/öneri.
- `run-google-pilot.mjs`: 48 örnek, sıralı, metrik + yerel sonuç dosyası; stdout’a kaynak metin basmaz.
- `blind-comparison.template.csv`: 48 satır; kaynak ve sağlayıcı adı yok.
- `evaluation-words.csv`, `evaluation-terms.csv`, `evaluation-passages.csv`: ayrı insan puanlama dosyaları.

## İnsan değerlendirmesi

**YAPILMADI.** Google çıktısı olmadığı için kör A/B tablosu doldurulamadı. `threshold_result` **NOT_EVALUATED**; insan değerlendirmesi olmadan PASS yok.

## Sonraki adım

Google yetkisi yenilendikten ve API/kota teyit edildikten sonra `run-google-pilot.mjs` çalıştırılacak; iki sağlayıcının çıktıları `build-blind-table.mjs` ile kör tabloya dönüştürülecek. Sağlayıcı otomatik değiştirilmeyecek; ücretli plan/faturalandırma açılmayacak; production entegrasyonu yapılmayacak.
