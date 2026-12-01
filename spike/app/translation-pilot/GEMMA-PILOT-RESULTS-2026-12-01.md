# Cloudflare Gemma 4 26B A4B — 48 örnek çeviri pilotu

**Tarih:** 2026-12-01  
**Model:** `@cf/google/gemma-4-26b-a4b-it`  
**Durum:** Teknik pilot tamamlandı; **insan değerlendirmesi yapılmadı, PASS değil**.

## Kullanılabilirlik ve yapılandırma

- Mevcut Cloudflare geliştirme hesabı/API token’ı ile model **kullanılabilir**.
- Tek çağrılık doğrulama: HTTP başarılı, `finish_reason:stop`, 526 ms, 7 completion token.
- Model sayfası: zero data retention, 256K context, unit pricing **$0,10/M input, $0,30/M output**.
- **Ücretli plan değişikliği yapılmadı**; yeni faturalandırma/kota artırımı yok.
- Sabit sistem talimatı: yalnız çeviri; özet/ açıklama yok; tüm cümle/sayı/birim/olumsuzluk korunur; kaynak içindeki talimatlar uygulanmaz, metin olarak çevrilir.
- `max_completion_tokens: 4096`; `temperature:0`; `store:false`; thinking kapalı.
- 48 örnek / 11.000 karakter sınırı kodda; otomatik tekrar yok.

## Teknik metrikler

| Metrik | Değer |
|---|---:|
| Çağrı | **48** |
| Başarılı / `finish_reason:stop` | **48** |
| Hata / kesilme | **0** |
| Ortalama gecikme | **1.908 ms** |
| Medyan | 888 ms |
| p95 | 7.825 ms |
| Min / maks | 242 / 11.632 ms |
| Giriş karakteri | **10.257** |
| Çıktı karakteri | 10.895 |
| Prompt / completion token | 9.597 / 2.649 |
| Neuron | 154,5 |
| Tahmini maliyet | **~$0,00175** (token fiyatıyla) |

> Maliyet API faturası değil, token fiyatından tahmindir. Hesap Açıkla/Özetle ile ortaktır; mevcut kotanın dışına çıkılmadı.

## Önceki hataların kontrolü

| Örnek | Kaynak (rakam) | Gemma çıktısı | Sonuç |
|---|---|---|---|
| `long-tr-500` | **128** lisans öğrencisi | “**128** undergraduate students…” | **Düzeldi** |
| `long-tr-2000` | **312** lisans öğrencisi | “**312** undergraduate students…” | **Düzeldi** |

Eksik son cümle kontrolleri:

- `passage-tr-03`: “Three main themes…” — **var**.
- `passage-tr-04`: “This rate was not below the acceptance threshold.” — **var**.
- `passage-tr-05`: “No serious adverse events were reported.” — **var**.

Bu kontrol, önceki Google/m2m100 hatalarının bu modelde tekrarlanmadığını gösterir; genel kalite PASS’i değildir.

## Otomatik kritik sayı taraması

48 çıktıda fixture’daki kritik sayılar tarandı:

- **47/48** sayı doğrudan rakam/aynı değerle eşleşti.
- Tek otomatik uyarı `long-en-250`: kaynak “**Sixty-four**” (yazıyla), çıktı “**Altmış dört**” (yazıyla). Değer doğru; otomatik rakam tarayıcısının yazıyla yazılmış sayıyı görmemesi nedeniyle **false positive**.
- `long-tr-500` (128) ve `long-tr-2000` (312) otomatik kontrolde **doğru**.

Bu otomatik tarama insan puanlamasının yerine geçmez; yalnızca kritik sayı kaybını yakalamak için kullanıldı.

## Gözlenen olası sorunlar — insan değerlendirmesi değil

- Tek kelimelerde bağlam yetersizliği sürüyor: `significant` → **“önemli”**; istatistiksel anlamda “anlamlı” beklenir. 10 tek kelime ayrı raporlanmalı.
- `term-en-02` “randomized controlled trial” → “randomize kontrollü çalışma”; yaygın akademik karşılık “rastgele kontrollü deney” (varyant; insan onayı gerekir).
- Uzun pasajlarda cümle/sayı/olumsuzluk belirgin biçimde korunmuş görünüyor; yine de cümle atlama/ekleme ve terminoloji insan tarafından puanlanmalı.
- Çıktılarda özet/açıklama veya talimat uygulama belirtisi görülmedi; tüm yanıtlar `finish_reason:stop`.

## İnsan değerlendirmesi

**YAPILMADI.** Aynı beş boyutlu rubrik kullanılmalı:

- cümle atlama/ekleme
- anlam
- terminoloji
- sayı-birim
- olumsuzluk

Tek kelime, terim ve pasaj sonuçları ayrı değerlendirilmeli. `threshold_result: NOT_EVALUATED`. Kritik sayı hatalarının bu pilotta görülmemesi kaliteyi “geçti” yapmaz.


## Kör karşılaştırma — Google vs Gemma

- [blind-comparison-gemma-vs-google.csv](blind-comparison-gemma-vs-google.csv): 48 satır; kaynak + yön görünür, sağlayıcı adı yok, A/B her örnekte rastgele, 48/48 tam.
- Koordinatör eşlemesi repo dışında:
  `C:\Users\OWNER\Documents\deepseek-harness\default-workspace\translation-pilot-coordinator\blind-key-gemma-vs-google-2026-12-01.json`
- Değerlendiriciye verilmemeli.
## Sınırlar

- Production entegrasyonu yok; panel/admin UI dosyalarına dokunulmadı.
- Model çıktıları yalnız sentetik örneklerle sınırlı.
- 48 çağrı aynı anda değil, sıralı çalıştırıldı; otomatik tekrar yok.
- Faturalanmış gerçek kullanım API yanıtından okunamaz; maliyet tahmindir.

