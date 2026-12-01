# Cloudflare m2m100 pilot sonucu — 2026-12-01

**Durum:** Sınırlı pilot tamamlandı; **production entegrasyonu yok**, ücretli plan/kota artırımı yok, sağlayıcı otomatik değiştirilmedi.

## Çalıştırma

- Model: `@cf/meta/m2m100-1.2b`
- Örnekler: 40 sentetik (10 kelime, 10 terim, 20 pasaj; 20 TR→EN + 20 EN→TR)
- Çağrı biçimi: sıralı, eşzamanlılık yok
- Kimlik: mevcut yetkili geliştirme hesabı (Açıkla/Özetle ile ortak hesap); yeni token/plan yok
- Kaynak metin stdout’a/loga yazılmadı; sonuç dosyası sentetik çeviriler içeriyor ve commit edilmedi.

## Gerçek metrikler

| Metrik | Sonuç |
|---|---:|
| İstenen çağrı | 40 |
| Başarılı | 39 |
| Hata | 1 |
| Hata oranı | **2,5%** |
| Ortalama gecikme | **943 ms** |
| Medyan | 790 ms |
| p95 | 2.513 ms |
| En düşük / en yüksek | 289 / 4.528 ms |
| Toplam gecikme (başarılı) | 36.788 ms |
| Girdi karakteri | 2.469 |
| Çıktı karakteri | 2.418 |
| Neuron (başarılı çağrılar) | **46,8** |
| Yaklaşık maliyet | **~$0,0005** (10.000 ücretsiz neuron/gün altında) |

Tek hata: `word-tr-04` (`köken`), `provider_error`, HTTP status yok; geçici ağ/timeout olabilir. Tek denemede bırakıldı; yeniden denenmedi.

## 2.000 karakter sınırı

| Kontrol | Sonuç |
|---|---|
| 2.001 karakter | Ağ çağrısından önce `selection_too_long` ile reddedildi |
| Tam 2.000 karakter | Çağrı 6.821 ms’de döndü; çıktı 722 karakter |
| `FINAL-MARKER-7` | **Bulunamadı** |
| Değerlendirme | **Başarı sayılmadı**; sessiz kesilme/bozulma riski |

2.000 karakter gözlemi anlamsız/bozuk bir çıktı üretti (`bu ilanı beğen ... This is testary ...`). Sağlayıcı yanıtında truncation bayrağı yok; bu nedenle sınır davranışı **FAIL/INCONCLUSIVE** olarak raporlanır. Adaptör çıktıyı kırpmıyor; yalnız 2.001+ girdiyi reddediyor.

## Kalite ön incelemesi — insan değerlendirmesi DEĞİL

> Aşağısı pilot çıktısının teknik ön incelemesidir. `evaluation.md` rubriği ve bağımsız insan puanlaması **tamamlanmadı**; bu nedenle “kalite geçti” denemez.

Gözlenen belirgin sorunlar:

- **Kritik anlam kaybı/atlama:**
  - `passage-tr-04`: son cümledeki “kabul eşiğinin altında değildi” olumsuzluğu tamamen düşmüş.
  - `passage-tr-05`: “Ciddi advers olay bildirilmedi” cümlesi düşmüş.
  - `passage-tr-03`: “üç ana tema belirlendi” cümlesi düşmüş.
- **Terminoloji hataları:**
  - `construct validity` → **“İnşaat validesi”** (ciddi yanlış)
  - `scale` → **“merdivenleri”**
  - `nitel araştırma yöntemi` → “The Nitel Research Method” (terim çevrilmemiş)
  - `istatistiksel anlamlılık` → “Statistical Meaning” (istatistiksel terim değil)
  - `randomized controlled trial` → “Randomly controlled experiment” (standart RCT karşılığı değil)
  - `statistically significant` → “önemli” (istatistiksel anlam kaybı)
- **Tek kelime bağlam yetersizliği:** 10/10 kelime `context_insufficient:true`; örnekler “not is”, “No is” gibi tek başına kullanılamaz çıktılar üretti. Bu, bağlam verilmeden kelime kalitesinin ölçülemeyeceğini doğruluyor.
- **Sayı/olumsuzluk:** Bazı pasajlarda sayılar ve olumsuzluk korunmuş olsa da yukarıdaki cümle atlamaları **kritik hata** adayıdır. Bu nedenle “kritik hata = 0” eşiği bu çıktılarla karşılanmış sayılamaz.

## Sonuç ve öneri

**m2m100, TR↔EN akademik metin için ilk sürüm adayı olarak yeterli görünmüyor.** Özellikle akademik terimler, çok anlamlı kelimeler ve pasaj sonu olumsuzlukları ciddi şekilde bozuluyor. 2.000 karakter sınırı da sessiz kesilme açısından güvenilir değil.

Öneri:

1. **Google Cloud Translation Advanced ile aynı 40 örnek üzerinden karşılaştırma pilotu** hazırla.
2. Karşılaştırmayı ayrı sağlayıcı adaptörü, ayrı `translation` ayarı/kotası ve aynı insan rubriğiyle yap.
3. Google pilotu da insan değerlendirmesi tamamlanmadan “geçti” ilan edilmesin.
4. Sağlayıcı otomatik değiştirilmesin; ücretli plan/kota artırımı ve production entegrasyonu bu kararın dışında kalsın.

İnsan değerlendirmesi için `evaluation-template.csv` ve `evaluation.md` hazırdır. Puanlama tamamlanmadan `threshold_result` **NOT_EVALUATED** kalmalıdır.
