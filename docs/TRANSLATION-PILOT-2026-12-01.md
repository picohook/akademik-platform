# Çeviri sağlayıcı pilotu — özet (2026-12-01)

Bu belge, okuyucudaki **Çevir** özelliğinin sağlayıcısını seçmek için 2026-12-01'de yapılan pilotların özetidir. Ayrıntılı çalışma bir araştırma dalında yapıldı ve repoya alınmadı. Bu belge yalnız sonuçları ve kararı kaydeder.

Bugün `main`'de çeviri motoru **Cloudflare Workers AI `@cf/google/gemma-4-26b-a4b-it`** (`spike/app/gemma-translation.mjs`, `spike/app/translation-service.mjs`). Bu karar aşağıdaki pilotlara dayanır.

## Yöntem

- **Örnekler:** Hepsi sentetik. 10 tek kelime, 10 terim, 20 pasaj (TR→EN ve EN→TR), ilk pilotta 40 örnek. Google ve Gemma pilotlarında 8 uzun pasaj eklendi (250–2.000 karakter), toplam 48.
- **Çağrılar:** Sıralı, otomatik tekrar yok, pilot başına 48 çağrı / 11.000 karakter üst sınırı.
- **Gizlilik:** Kaynak metin loglanmadı. Ücretli plan değişikliği, kota artırımı, servis hesabı veya kalıcı API anahtarı oluşturulmadı.
- **Kalite:** Beş boyutlu bir insan rubriği hazırlandı (cümle atlama/ekleme, anlam, terminoloji, sayı-birim, olumsuzluk) ve sağlayıcı adı gizli kör karşılaştırma tabloları üretildi. **İnsan değerlendirmesi yapılmadı.** Aşağıdaki kalite gözlemleri çıktının açık hata taramasıdır, resmî eşik sonucu değildir.

## Sonuçlar

| | Cloudflare m2m100-1.2b | Google Cloud Translation Advanced v3 | Cloudflare Gemma 4 26B A4B |
|---|---|---|---|
| Örnek | 40 | 48 | 48 |
| Başarılı | 39 (%2,5 hata) | 48 (yapılandırma düzeltmesinden sonra) | 48, hepsi `finish_reason:stop` |
| Ortalama / p95 gecikme | 943 / 2.513 ms | 309 / 430 ms | 1.908 / 7.825 ms |
| Tahmini maliyet (pilot) | ~$0,0005 | ~$0,21 | ~$0,002 |
| Kritik sayı hatası | Gözlenmedi, ama cümle atlamaları var | **2** (128→12, 312→32) | **0** |
| Pasaj sonu cümle atlaması | **3** (olumsuzluk ve sonuç cümleleri düştü) | Belirgin değil | Yok |
| Terminoloji | Ciddi hatalar | Çoğunlukla iyi, birkaç varyant | Çoğunlukla iyi, birkaç varyant |

Maliyetler fatura değil, liste fiyatından tahmindir.

### m2m100

- Akademik terimlerde ciddi hatalar: `construct validity` → "İnşaat validesi", `scale` → "merdivenleri", `istatistiksel anlamlılık` → "Statistical Meaning".
- Pasaj sonlarında anlamı değiştiren atlamalar: "kabul eşiğinin altında değildi" olumsuzluğu, "Ciddi advers olay bildirilmedi" cümlesi ve "üç ana tema belirlendi" cümlesi çeviride yok.
- Tam 2.000 karakterlik girdi anlamsız bir çıktı üretti ve sondaki işaret kayboldu. Sağlayıcı kesilme bildirmediği için **sessiz kesilme riski** var.
- Sonuç: akademik TR↔EN için yeterli görülmedi.

### Google Cloud Translation Advanced

- İlk 48 çağrı yapılandırma yüzünden 403 döndü (OAuth isteğinde `x-goog-user-project` başlığı yoktu). Düzeltilince 48/48 başarılı. Bütün süreç sayılırsa başarı 48/96.
- **Kritik sayı hatası:** Rakamla yazılmış sayılar yanlış çevrildi. "**128** lisans öğrencisi" → "**Twelve** undergraduate students", "**312** lisans öğrencisi" → "**Thirty-two** undergraduate students". Hata tekrar denemede de aynı çıktı. Ham API yanıtı incelendi; hata adaptörden değil, doğrudan sağlayıcıdan geliyor.
- En hızlı seçenek, ama kaynak metindeki sayıyı değiştirmesi akademik metin için kabul edilemez.

### Gemma 4 (Cloudflare Workers AI)

- 48/48 başarılı, kesilme yok. Sabit sistem talimatı: yalnız çeviri; cümle, sayı, birim ve olumsuzluk korunur; kaynaktaki talimatlar uygulanmaz. `temperature: 0`, `store: false`.
- Google'ın sayı hataları ve m2m100'ün atladığı üç cümle Gemma'da **doğru**. Otomatik sayı taramasında 48 çıktının 47'si doğrudan eşleşti. Tek uyarı yazıyla yazılmış bir sayıydı ("Sixty-four" → "Altmış dört") ve değer doğruydu.
- Mevcut Cloudflare hesabı ve Açıkla/Özetle ile aynı limit/audit altyapısı kullanılabiliyor. Sağlayıcı sayfasına göre zero data retention.

## Üç sağlayıcıda ortak kalan sorunlar

- **Tek kelime bağlamı:** Bağlamsız tek kelimede istatistiksel anlam kayboluyor (`significant` → "önemli", "anlamlı" yerine; `bias` → "ön yargı", "yanlılık" yerine). Bu, seçimin bağlamıyla gönderilmesi gerektiğini gösteriyor.
- **Terim varyantları:** "randomized controlled trial" ve "construct validity" için birden fazla kabul edilebilir karşılık çıktı. İnsan onayı gerekir.

## Karar

- **m2m100** elendi (terminoloji, cümle atlama, sessiz kesilme).
- **Google** elendi (kaynak metindeki sayıları değiştiriyor; ayrıca yeni tedarikçi gerektiriyor ve pilotta Gemma'dan yaklaşık 100 kat pahalıydı).
- **Gemma 4** seçildi ve çeviri özelliği bu modelle geliştirildi. Sürüm hazırlığı için bkz. [TRANSLATION-RELEASE-CANDIDATE.md](TRANSLATION-RELEASE-CANDIDATE.md) ve [runbooks/translation-production-launch.md](runbooks/translation-production-launch.md).

## Açık kalan

- Kör karşılaştırma tablolarıyla **insan değerlendirmesi hiç yapılmadı**. Kalite için resmî bir "geçti" sonucu yok.
- Pilot verisi, kör tablolar ve sağlayıcı eşlemeleri repo dışında arşivlendi.
