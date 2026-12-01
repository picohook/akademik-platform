# Çeviri kalite değerlendirme rubriği

Bu rubrik insan değerlendirmesi içindir. `run-pilot.mjs` kaliteyi otomatik olarak geçirmez.

## Puanlama

Her örnek için iki puan (1–5):

| Puan | Anlam | Terminoloji |
|---|---|---|
| 5 | Anlam tam; nüans/olumsuzluk korunmuş | Doğru, tutarlı akademik terim |
| 4 | Küçük üslup sorunu; anlam ve kritik bilgi doğru | Kabul edilebilir terim; küçük tutarsızlık |
| 3 | Anlam çoğunlukla doğru; belirgin ifade/terim sorunu | Zayıf/yanlış terim ama anlaşılır |
| 2 | Önemli anlam kaybı veya yanlış terim | Terim yanlış; okuyucu yanılabilir |
| 1 | Anlam yanlış/ters veya kullanılamaz | Terim tamamen yanlış |

- **Kullanılabilir:** 4 veya 5; hedef dilde doğal ve kritik bilgi doğru.
- **Kritik hata (0 tolerans):** olumsuzluğun ters dönmesi, sayının/birimin yanlış olması, kısaltmanın yanlış açılması, nedensellik/istatistiksel anlamın tersine dönmesi.
- **Tek kelime:** bağlam yetersizliği ayrı sütunda `evet` olarak işaretlenir. Bu, çevirinin yanlış olduğu anlamına gelmez; tek başına değerlendirilemez.
- **Olumsuzluk:** `not`, `no`, `none`, `cannot`, `did not` gibi ifadelerin hedef dilde korunup korunmadığı ayrıca kontrol edilir.
- **Sayı/birim/kısaltma:** kaynak ve referanstaki değerler birebir karşılaştırılır; biçim farkı (1,2 vs 1.2) kabul edilebilir, değer farkı değil.

## Kabul eşiği (öneri)

| Ölçüt | Eşik |
|---|---|
| Anlam ortalaması | ≥ 4,0 / 5 |
| Terminoloji ortalaması | ≥ 4,0 / 5 |
| Kullanılabilir örnek | ≥ %90 |
| Kritik hata | **0** |
| İnsan değerlendirmesi | Zorunlu |

Eşikler örnek bazında değil, 40 örneğin tamamı ve iki yön için ayrı ayrı raporlanır. Sonuç “geçti” diye ilan edilmeden önce en az bir insan değerlendirici ve %20 örnekte ikinci gözden geçirme gerekir.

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
