# Google Cloud Translation Advanced — pilot hazırlık durumu

**Tarih:** 2026-12-01  
**Durum:** Adaptör ve testler hazır; **canlı Google pilotu çalıştırılmadı**.

## Yetki / kota kontrolü

Salt-okunur kontrol:

```text
gcloud account:  agursel@gmail.com
gcloud project:  libedge-drive-integration
token refresh:   invalid_grant — “gcloud auth login” gerekli
```

Bu nedenle:

- Cloud Translation API’nin etkin olup olmadığı doğrulanamadı.
- Proje kotası/ücretsiz karakter hakkı doğrulanamadı.
- **Hiç Google API çağrısı yapılmadı.**
- Yeni ücretli hesap, faturalandırma veya kota artırımı **etkinleştirilmedi**.

## Gereken erişim

1. `gcloud auth login` ile `agursel@gmail.com` hesabının yeniden yetkilendirilmesi **veya** yetkili bir servis hesabı.
2. `libedge-drive-integration` projesinde **Cloud Translation API** (`translate.googleapis.com`) etkin olmalı.
3. Çağrıyı yapan kimlikte Cloud Translation kullanım yetkisi (ör. `roles/cloudtranslate.user`) ve proje kotası bulunmalı.
4. Pilot için ayrı ve kısa ömürlü OAuth access token; production anahtarı kullanılmamalı.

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
