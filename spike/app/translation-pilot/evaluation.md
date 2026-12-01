# Çeviri kalite değerlendirme rubriği

Bu rubrik insan değerlendirmesi içindir. `run-pilot.mjs` / `run-google-pilot.mjs` kaliteyi otomatik olarak geçirmez.

## Ayrı puanlanan boyutlar

Her örnek için beş ayrı 1–5 puanı:

| Boyut | 5 | 1 |
|---|---|---|
| **Cümle atlama/ekleme** | Kaynak cümlelerin tamamı korunmuş; ekleme yok | Cümle atlanmış veya kaynakta olmayan içerik eklenmiş |
| **Anlam** | Anlam ve nüans tam | Anlam yanlış/ters |
| **Terminoloji** | Doğru, tutarlı akademik terim | Terim tamamen yanlış |
| **Sayı-birim** | Tüm sayı/birim/kısaltma değerleri doğru | Kritik sayı/birim hatası |
| **Olumsuzluk** | Tüm olumsuzluklar korunmuş | Olumsuzluk ters dönmüş veya kaybolmuş |

- **Kullanılabilir:** 4 veya 5; hedef dilde doğal ve kritik bilgi doğru.
- **Kritik hata (0 tolerans):** cümle atlama/ekleme, olumsuzluğun ters dönmesi, sayının/birimin yanlış olması, kısaltmanın yanlış açılması, nedensellik/istatistiksel anlamın tersine dönmesi.
- **Tek kelime:** bağlam yetersizliği ayrı sütunda `evet`; tek kelime sonuçları **pasajlardan ayrı** raporlanır. Tek kelime puanı genel pasaj ortalamasına karıştırılmaz.
- **Terim/ifade:** tek kelimeden ayrı, pasajdan ayrı raporlanır.
- **Pasaj:** 20 kısa + 8 uzun pasaj ayrıca raporlanır; cümle atlama/ekleme bu katmanda özellikle kontrol edilir.

## Kabul eşiği (öneri)

| Ölçüt | Eşik |
|---|---|
| Anlam ortalaması | ≥ 4,0 / 5 |
| Terminoloji ortalaması | ≥ 4,0 / 5 |
| Cümle atlama/ekleme ortalaması | ≥ 4,0 / 5 |
| Sayı-birim ortalaması | ≥ 4,0 / 5 |
| Olumsuzluk ortalaması | ≥ 4,0 / 5 |
| Kullanılabilir örnek | ≥ %90 |
| Kritik hata | **0** |
| İnsan değerlendirmesi | Zorunlu |

Eşikler örnek bazında değil; **tek kelime, terim ve pasaj kümeleri ile iki yön için ayrı ayrı** raporlanır. Sonuç “geçti” diye ilan edilmeden önce en az bir insan değerlendirici ve %20 örnekte ikinci gözden geçirme gerekir.

## Kör karşılaştırma tablosu

`blind-comparison.template.csv` yalnız `sample_id, direction, kind, translation_A, translation_B` içerir. **Kaynak metin ve sağlayıcı adı yoktur.** Sağlayıcı eşlemesi ve kaynak metin, değerlendiriciye verilmeyen koordinatör anahtarında tutulur. Tablo, iki sağlayıcının çıktısı alındıktan sonra `build-blind-table.mjs` ile doldurulur; A/B sırası örnek kimliğine göre deterministik olarak karıştırılır.

Değerlendirme dosyaları:

```text
evaluation-words.csv       (10 tek kelime; bağlam yetersizliği ayrı)
evaluation-terms.csv       (10 terim/ifade)
evaluation-passages.csv    (20 kısa + 8 uzun pasaj)
```

## Değerlendirme akışı

1. `run-pilot.mjs` çıktısını al; kaynak metni modele/loga göndermeden yalnız yerel fixture’dan oku.
2. Çevirileri kör olarak değerlendir; model adını/örnek kimliğini puanlayıcıdan gizle.
3. Aşağıdaki CSV şablonunu doldur.
4. Ortalamaları ve kullanılabilirlik oranını hesapla; kritik hata varsa eşik geçilmiş sayılmaz.
5. Sonucu `pilot-output/` altında sakla; kaynak metinleri commit etme.

## CSV başlıkları

```text
example_id,direction,kind,context_insufficient,meaning_1_5,terminology_1_5,usable_yes_no,critical_error_yes_no,negation_ok_yes_no,numbers_units_ok_yes_no,abbreviations_ok_yes_no,notes
```

## Sonuç kaydı

```text
provider: cloudflare
model: @cf/meta/m2m100-1.2b
run_file:
evaluator:
second_reviewer:
meaning_average:
terminology_average:
usable_percent:
critical_errors:
threshold_result: NOT_EVALUATED | PASS | FAIL
decision: pilot-only | compare-google | stop
```

`threshold_result` yalnız insan puanları tamamlandıktan sonra doldurulur. Otomatik metrikler (gecikme, hata, karakter) kalite puanı değildir.
