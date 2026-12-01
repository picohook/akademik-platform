# Cloudflare m2m100 — sınırlı kalite pilotu

**Durum:** Yalnız pilot. Production sunucusuna import edilmiyor, UI/panel açılmıyor, feature flag açılmıyor, ücretli plan/kota artırımı yapılmıyor.

## Amaç

TR↔EN için Cloudflare `@cf/meta/m2m100-1.2b` çeviri kalitesini, gerçek gecikme/hata davranışını ve 2.000 karakter sınırını insan değerlendirmesine hazırlamak. Bu pilot **kaliteyi otomatik olarak “geçti” ilan etmez**.

## Durum: m2m100 durduruldu, Google karşılaştırması hazırlanıyor

m2m100 pilotunda cümle atlamaları ve ciddi terim hataları görüldü; **production geliştirmesi durduruldu**. Bu dalda Google Cloud Translation Advanced adaptörü, 48 örneklik genişletilmiş set ve kör değerlendirme tablosu hazırlanıyor. Ayrıntılar:

- `GOOGLE-PILOT-STATUS.md`: yetki/kota durumu, gereken erişim, tahmini maliyet.
- `RAW-COMPARISON-2026-12-01.md`: ham Cloudflare yanıtı ile adaptör çıktısının eşitliği; eksik cümlelerin adaptör kaynaklı olmadığı.
- `google-adapter.mjs`, `long-examples.json`, `run-google-pilot.mjs`.
- `evaluation-words.csv`, `evaluation-terms.csv`, `evaluation-passages.csv`.
- `blind-comparison.template.csv`: kaynak metin + yön görünür, sağlayıcı adı gizli, örnek bazında rastgele A/B tablo iskeleti.

## Dosyalar

| Dosya | Rol |
|---|---|
| `adapter.mjs` | Cloudflare m2m100 çağrısı; yalnız seçili metin + dil; 2.000 karakter üstünü **istek öncesi** reddeder |
| `settings.mjs` | Ayrı `translation` ayarı/kotası/env ad alanı; varsayılan kapalı |
| `transfer-policy.mjs` | Yerel belge aktarımı için açık işlem/onay; dosya adı, yol, not, tam belge reddi |
| `examples.json` | 40 sentetik örnek: 10 kelime, 10 terim/ifade, 20 kısa pasaj; 20 TR→EN + 20 EN→TR |
| `run-pilot.mjs` | Sıralı, sınırlı çağrı; metrik + sonuç dosyası; kaynak metni stdout’a yazmaz |
| `pilot.test.mjs` | Adaptör, ayar, transfer politikası ve fixture sözleşmesi testleri |
| `evaluation.md` | İnsan değerlendirme rubriği ve kabul eşiği |

## Örnek kapsamı

- **10 tek kelime:** 5 TR→EN, 5 EN→TR. Tamamı `context_insufficient:true`; bağlam yetersizliği ayrıca kaydedilir.
- **10 akademik terim/ifade:** 5’er yön.
- **20 kısa akademik pasaj:** 10’ar yön.
- Odaklar: olumsuzluk, sayı, birim, kısaltma, teknik terim, çok anlamlılık.
- Tüm metinler bu pilot için yazılmış **sentetik** metinlerdir; üçüncü taraf kitap/makale/Wikipedia metni yoktur. Referanslar değerlendirme yardımcısıdır, model çıktısı değildir.

## Ayrı çeviri ayarı ve kota

Mevcut `Açıkla/Özetle` ayarı (`ai` anahtarı, `LIBREAD_AI_*`) **kullanılmaz**. Çeviri için:

```text
DB ayar anahtarı:       translation   (varsayılan enabled:false)
Env dış sınır:          TRANSLATION_ENABLED=0
Env kimlik:             TRANSLATION_ACCOUNT_ID / TRANSLATION_API_TOKEN / TRANSLATION_MODEL
Env limitleri:          TRANSLATION_USER_PER_MINUTE=3
                        TRANSLATION_USER_PER_DAY=20
                        TRANSLATION_GLOBAL_PER_DAY=60
Uygulama sınırı:        en fazla 2.000 karakter/seçim
```

Kota tavanları: 10/dakika, 100/kullanıcı/gün, 300/global/gün. Token/account/model DB’ye yazılmaz; admin yalnız açar/kapatır ve limitleri düşürür. Ayar değişiklikleri auditlenir; seçili metin audit’e girmez.

**Pilot istisnası:** `run-pilot.mjs`, yetkili mevcut geliştirme hesabını kullanmak için sırasıyla `TRANSLATION_API_TOKEN`, `PILOT_CLOUDFLARE_API_TOKEN`, `LIBREAD_AI_API_TOKEN` adlarını kabul eder. Bu yalnız komut satırı pilotudur; production adaptörü bu fallback’i kullanmamalıdır. Token hiçbir zaman stdout’a/loga yazılmaz.

## Çalıştırma

Kuru çalıştırma (ağ yok):

```bash
node spike/app/translation-pilot/run-pilot.mjs --dry-run
```

Sınırlı gerçek pilot (mevcut yetkili geliştirme kimliğiyle; yalnız bu ortamda):

```bash
TRANSLATION_API_TOKEN=... TRANSLATION_ACCOUNT_ID=... \
node spike/app/translation-pilot/run-pilot.mjs --limit=40
```

- Çağrılar sıralıdır; eşzamanlılık yok.
- Varsayılan 40 örnek + bir 2.000 karakter sınır testi.
- Sonuçlar `pilot-output/` altında **izlenmeyen** JSON’a yazılır; stdout yalnız metrikleri basar.
- Kaynak metin uygulama loglarına yazılmaz. Sonuç dosyası sentetik çeviriler içerir; insan değerlendirmesi için yerelde tutulmalı, commit edilmemelidir.
- `--no-boundary` yalnız hata ayıklama içindir; kabulde kullanılmaz.

## 2.000 karakter testi

- 2.001 karakter **ağ çağrısından önce** `selection_too_long` ile reddedilir.
- Tam 2.000 karakterlik sentetik metin modele gönderilir; sonunda `FINAL-MARKER-7` vardır.
- Sağlayıcı yanıtında açık bir truncation bayrağı yoksa, işaretin kaybolması **başarı değil**, inceleme gerektiren olası sessiz kesilme olarak raporlanır.
- Adaptör çıktıyı kırpmaz; çıktı uzunluğu ayrıca raporlanır.

## İnsan değerlendirmesi

`evaluation.md` rubriği uygulanmadan “kalite geçti” denemez. Otomatik kontrol yalnız sayı/olumsuzluk gibi kritik işaretleri **işaretler**; anlam ve terminoloji puanı insan tarafından verilir.

## Yerel Belgelerim

- Mevcut “Yedek dışa aktar” davranışı değiştirilmez.
- Gelecekteki çeviri, yedek dışa aktarmadan **ayrı** bir kullanıcı işlemidir.
- Yalnız seçili metin gönderilir; dosya adı/yolu, notlar, tam belge, sayfa/CFI veya kullanıcı kimliği gönderilmez.
- Açık “cihaz dışına gönderilecek” onayı olmadan ağ isteği yoktur.
- `transfer-policy.mjs` bu sözleşmeyi test eder; UI henüz yok.

## Karar sınırı

Cloudflare pilotu kalite kapısını geçerse bile bu, nihai sağlayıcı seçimi değildir. Kalite yetersizse **Google Cloud Translation Advanced karşılaştırması önerilir**; otomatik sağlayıcı değişimi yapılmaz. Ücretli plan/kota artırımı ve production entegrasyonu bu çalışmanın dışındadır.

