# Uzun TR→EN örnekleri — kaynak → istek → ham yanıt → adaptör zinciri

**Tarih:** 2026-12-01  
**Kapsam:** yalnız `long-tr-500` ve `long-tr-2000`  
**İlk pilot sonucu:** değiştirilmedi  
**Tekrar:** her örnek için **bir kez**; toplam 2 çağrı

## Kayıt: yön, dil, model, endpoint

| Alan | Değer |
|---|---|
| Örnekler | `long-tr-500`, `long-tr-2000` |
| Yön | **TR→EN** |
| Kaynak / hedef dil | `tr` / `en` |
| Adaptör model etiketi | `translation-advanced-v3` |
| Gerçek istek modeli | **Belirtilmedi**; Google v3 varsayılan NMT modeli |
| Endpoint | `https://translation.googleapis.com/v3/projects/libedge-drive-integration/locations/global:translateText` |
| Quota project | `x-goog-user-project: libedge-drive-integration` |
| İlk pilot dosyası | `pilot-output/google-translation-advanced-2026-12-01T10-35-36-843Z.json` |
| Adli kayıt | `pilot-output/long-chain-forensics.json` |

İlk çalıştırmada ham yanıt gövdesi saklanmamıştı; kullanıcıya sunulan adaptör çıktısı saklıydı. Tekrar çalıştırmada ham yanıt ve adaptör çıktısı ayrıca kaydedildi. Adaptör bu örneklerde yalnızca HTML entity normalizasyonu ve `trim()` yapıyor; ilk ve tekrar adaptör çıktıları birebir aynı.

## `long-tr-500`

### İlgili kaynak ve çıktı cümlesi

| Aşama | Metin |
|---|---|
| **Fixture kaynağı** | “Çalışmaya **128** lisans öğrencisi katıldı; katılımcılar deney ve kontrol gruplarına seçkisiz olarak atandı.” |
| **Gerçekten gönderilen** | Aynı cümle; yalnız baştaki/sondaki boşluklar `trim()` edildi. Sayı **rakamla**: `128`. |
| **Ham Google yanıtı** | “**Twelve** undergraduate students participated in the study; participants were randomly assigned to experimental and control groups.” |
| **Adaptör çıktısı** | Ham yanıtın `trim()` edilmiş hali; “Twelve…” |
| **İlk pilot çıktısı** | Aynı: “Twelve undergraduate students…” |
| **Tekrar çıktısı** | Aynı: “Twelve undergraduate students…” |

**Sayı:** Kaynakta **rakamla 128**, çıktıda **yazıyla Twelve**. 128→12 kritik sayı hatası ham Google yanıtında oluşuyor; adaptör kaynaklı değil.

## `long-tr-2000`

| Aşama | Metin |
|---|---|
| **Fixture kaynağı** | “Araştırmaya **312** lisans öğrencisi katıldı.” |
| **Gerçekten gönderilen** | Aynı cümle; yalnız baştaki/sondaki boşluklar `trim()` edildi. Sayı **rakamla**: `312`. |
| **Ham Google yanıtı** | “**Thirty-two** undergraduate students participated in the research.” |
| **Adaptör çıktısı** | Ham yanıtın `trim()` edilmiş hali; “Thirty-two…” |
| **İlk pilot çıktısı** | Aynı: “Thirty-two undergraduate students…” |
| **Tekrar çıktısı** | Aynı: “Thirty-two undergraduate students…” |

**Sayı:** Kaynakta **rakamla 312**, çıktıda **yazıyla Thirty-two**. 312→32 kritik sayı hatası ham Google yanıtında oluşuyor; adaptör kaynaklı değil.

## Doğrulama

- Her iki örnekte de `initialOutput === adapterOutput` → **true**.
- Her iki tekrar HTTP **200** döndü; ham çıktı ve adaptör çıktısı aynı.
- Tekrar sonuçları ilk sonuçları **değiştirmedi**; ilk dosya korunuyor.
- İlk ve tekrar çıktıları birebir aynı olduğu için sayı hatası tekrarlanabilir; “retry ile düzeldi” değil.
- Bulgular doğru örneklerle eşleşiyor: `long-tr-500` kaynak 128, `long-tr-2000` kaynak 312.

## Çağrı muhasebesi

| Aşama | Deneme | Sonuç |
|---|---:|---|
| API açık değilken/yanlış quota project ile pilot batch | 48 | 48 × **403** |
| Düzeltilmiş pilot batch | 48 | **48 × 200** |
| **Pilot toplamı** | **96** | **48 başarı / 48 yapılandırma hatası** |
| Ayrı tanılama | 1 | 403 (quota project teşhisi) |
| Adli tekrar | 2 | 2 × 200 |

> **Düzeltilmiş çalışmanın hata oranı %0’dır; bütün sürecin hata oranı değildir.** Pilot batch’leri birlikte değerlendirildiğinde başarı oranı 48/96 = %50’dir. Tanılama ve adli tekrar pilot kalite verisinden ayrıdır.

## Kullanım ve maliyet

- Başarılı pilot girdisi: **10.257 karakter**
- Adli tekrar girdisi: **2.395 karakter** (583 + 1.812)
- Tanılama: 4 karakter (403; translation olarak faturalanması beklenmez)
- Başarısız 403 isteklerinin faturalanması beklenmez; bu, fatura kaydıyla ayrıca doğrulanmalıdır.
- Tahmini:
  - Pilot yalnız: 10.257 / 1.000.000 × $20 ≈ **$0,205**
  - Adli tekrar da faturalanırsa: 12.652 karakter ≈ **$0,253**
- **Faturalanmış gerçek kullanım:** API yanıtından okunamaz; Cloud Billing kullanım dışa aktarımı olmadan doğrulanamaz. Yukarıdakiler tahmindir; fatura değildir. Kota artırımı yapılmadı.

## İnsan değerlendirmesi

- [blind-comparison.csv](blind-comparison.csv): 48 satır; kaynak + yön görünür, sağlayıcı adı yok, A/B her örnekte rastgele.
- 47/48 tam çift; `word-tr-04` m2m100 sağlayıcı hatası nedeniyle bir taraf `[ÇEVİRİ ALINAMADI]`.
- Koordinatör eşlemesi repo dışında ayrı saklandı:
  `C:\Users\OWNER\Documents\deepseek-harness\default-workspace\translation-pilot-coordinator\blind-key-2026-12-01.json`
- Eşleme değerlendiriciye verilmemelidir.
- İnsan değerlendirmesi yapılmadı; **PASS değil**; `threshold_result: NOT_EVALUATED`.

## Sınır

Production entegrasyonu yok; panel/admin UI dosyalarına dokunulmadı. Bu adli tekrar yalnız iki sentetik örneği kapsar; genel çeviri kalitesi sonucu değildir.
