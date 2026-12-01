# Google Cloud Translation Advanced — 48 örnek pilot sonucu

**Tarih:** 2026-12-01  
**Durum:** Teknik pilot tamamlandı; **insan kalite değerlendirmesi yapılmadı, PASS değil**.

## Çalıştırma

- Proje: `libedge-drive-integration`
- API: `translate.googleapis.com` — **ENABLED**
- Billing: proje `getBillingInfo` — **billingEnabled:true**
- Aktif hesap: `agursel@gmail.com`
- Quota project header: `x-goog-user-project: libedge-drive-integration`
- Model: Cloud Translation Advanced v3
- Örnek: **48** (40 çekirdek + 8 uzun)
- Sınırlar: **48 çağrı / 11.000 karakter**; otomatik tekrar yok
- Kullanılan: **10.257 karakter**
- Yeni faturalandırma, kota artırımı, servis hesabı/anahtarı **yok**

### İlk deneme / düzeltme

İlk 48 çağrı, OAuth isteğinde quota project header’ı olmadığı için **403** döndü. Tek bir tanılama çağrısı nedeni `SERVICE_DISABLED / quota project` olarak gösterdi. `x-goog-user-project` eklendikten sonra pilot **bir kez** yeniden çalıştırıldı. Otomatik retry döngüsü yok.

## Çağrı muhasebesi

| Aşama | Deneme | Sonuç |
|---|---:|---|
| İlk yapılandırma batch’i | 48 | 48 × 403 |
| Düzeltilmiş pilot batch’i | 48 | 48 × 200 |
| **Pilot toplamı** | **96** | **48 başarı / 48 hata** |
| Ayrı tanılama | 1 | 403 (quota project) |
| Adli tekrar (yalnız 2 uzun örnek) | 2 | 2 × 200 |

- **Düzeltilmiş batch hata oranı: %0.**
- **Pilot batch’lerinin toplamı: %50 başarı** (48/96); bu, bütün sürecin hata oranıdır.
- Tanılama ve adli tekrar pilot kalite verisinden ayrıdır.

Ayrıntılı zincir: [LONG-CHAIN-FORENSICS.md](LONG-CHAIN-FORENSICS.md)

## Teknik sonuç

| Metrik | Değer |
|---|---:|
| Nihai batch istenen | 48 |
| Nihai batch başarılı | **48** |
| Nihai batch hata | **0** |
| Nihai batch hata oranı | **0%** |
| Ortalama gecikme | **309 ms** |
| Medyan | 321 ms |
| p95 | 430 ms |
| En düşük / en yüksek | 143 / 699 ms |
| Giriş karakteri | **10.257** |
| Çıktı karakteri | 11.000 |
| Pilot tahmini liste maliyeti | **~$0,205** (`~$20/1M karakter`; mevcut billing) |
| Adli tekrar da faturalanırsa tahmini toplam | **~$0,253** |

> İlk 403’lü 48 istek teknik başarısızlıktır; fakat nihai batch 48/48 başarılıdır. Kalite puanı değildir. Gerçek fatura kullanımı API yanıtından okunamaz; yukarıdakiler tahmindir.

## Gözlenen çeviri sorunları — ön inceleme

Bunlar bağımsız insan değerlendirmesi **değildir**; yalnızca pilot çıktısının açık hata taramasıdır. `threshold_result` **NOT_EVALUATED**.

### Kritik sayı hataları

- `long-tr-500`: kaynak **128 lisans öğrencisi** → çeviri **“Twelve undergraduate students”**. Sayı 128→12; kritik.
- `long-tr-2000`: kaynak **312 lisans öğrencisi** → çeviri **“Thirty-two undergraduate students”**. Sayı 312→32; kritik.

Bu iki hata tek başına “kritik hata = 0” eşiğinin geçilmesini engeller; yine de tam insan puanlaması gerekir.

### Terminoloji / bağlam

- `term-en-03` “construct validity” → **“yapısal geçerlilik”**; yaygın karşılık “yapı geçerliliği” (kabul edilebilir varyant olarak insan onayı gerekir).
- `term-tr-05` “rastgele kontrollü deney” → “randomized controlled experiment”; standart “randomized controlled trial” değil.
- Tek kelimelerde bağlam yetersizliği sürüyor:
  - `significant` → “önemli” (istatistiksel “anlamlı” değil)
  - `bias` → “ön yargı” (istatistiksel “yanlılık” değil)
  - Tüm 10 tek kelime `context_insufficient` olarak ayrı raporlanmalı.

### Cümle atlama/ekleme

- 48 çıktıda **belirgin son-cümle atlaması görülmedi**; uzun pasajların sonuç/olumsuzluk cümleleri korunmuş görünüyor.
- Yine de insan değerlendirmesi cümle atlama/ekleme boyutunu ayrıca puanlamalıdır.

### Sayı/olumsuzluk

- Çoğu sayı, birim ve olumsuzluk korunmuş; ancak yukarıdaki iki kritik sayı hatası vardır.
- Google’ın ilk denemede 403 alması kalite hatası değildir; quota project yapılandırmasıydı.

## Kör karşılaştırma tablosu

- [blind-comparison.csv](blind-comparison.csv): 48 satır.
- Kaynak metin + yön görünür.
- Sağlayıcı adı yok.
- A/B sırası her örnek için ayrı rastgele seçildi.
- 47/48 çift tam; `word-tr-04` m2m100 sağlayıcı hatası nedeniyle bir taraf `[ÇEVİRİ ALINAMADI]`.
- Koordinatör eşlemesi `pilot-output/blind-key.coordinator.json` içinde ve commit edilmedi.

## Kalite kararı

**PASS değil.** İnsan değerlendirmesi yapılmadı; 5 boyutlu rubrik ve ayrı tek-kelime/terim/pasaj dosyaları bekliyor. Kritik sayı hataları nedeniyle Google için de “geçti” denemez; ancak bu, insan puanlaması tamamlanmadan resmî bir eşik sonucu değildir.

## Sonraki adım

İnsan değerlendiriciler `evaluation-words.csv`, `evaluation-terms.csv`, `evaluation-passages.csv` dosyalarını doldurmalı; ardından 5 boyut ortalaması, kullanılabilirlik oranı ve kritik hata sayısı raporlanmalı. Production entegrasyonu ve panel değişikliği bu çalışmanın dışında.
